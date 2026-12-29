#!/usr/bin/env python3
"""Upgrade test on an emulator, see README.md. Usage: run.py OLD.apk NEW.apk (test builds with hook.ts, x86_64)."""
import http.server, json, os, queue, subprocess, sys, threading, time

PKG = 'dev.ortix.wallet'
DATA = f'/data/data/{PKG}'
OLD, NEW = sys.argv[1:3]
SERIAL = os.environ.get('SERIAL', 'emulator-5554')
todo, replies = queue.Queue(), queue.Queue()


class Handler(http.server.BaseHTTPRequestHandler):
    def _send(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            self._send(todo.get_nowait())
        except queue.Empty:
            self._send({})

    def do_POST(self):
        replies.put(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self._send({})

    def log_message(self, *args):
        pass


def sh(*args, check=True):
    p = subprocess.run(args, capture_output=True, text=True)
    if check and p.returncode:
        raise SystemExit(f'{args}: {p.stdout}{p.stderr}')
    return p.stdout.strip()


adb = lambda *a, **k: sh('adb', '-s', SERIAL, *a, **k)
btc = lambda *a: sh('docker', 'exec', 'ortix-btc', 'bitcoin-cli', '-regtest', '-rpcuser=u', '-rpcpassword=p', *a)
lncli = lambda *a: json.loads(sh('docker', 'exec', 'ortix-lnd', 'lncli', '--network=regtest', *a) or '{}')
counter = 0


def ask(name, arg=None, timeout=120):
    global counter
    counter += 1
    while not todo.empty():
        todo.get()
    todo.put({'id': counter, 'name': name, 'arg': arg})
    end = time.time() + timeout
    while True:
        reply = replies.get(timeout=max(0.1, end - time.time()))
        if reply['id'] == counter:
            break
    if 'error' in reply:
        raise SystemExit(f'{name}: {reply["error"]}')
    return reply['result']


def wait(what, check, timeout=150):
    end = time.time() + timeout
    while time.time() < end:
        value = check()
        if value:
            return value
        time.sleep(1.5)
    raise SystemExit('timeout: ' + what)


def start():
    adb('shell', 'am', 'force-stop', PKG)
    adb('shell', 'monkey', '-p', PKG, '-c', 'android.intent.category.LAUNCHER', '1')


def ready(channels):
    last = {}

    def check():
        ask('refresh', timeout=180)
        state = ask('dump')
        last.update(phase=state['phase'], channels=state.get('channels'))  # none until the wallets are loaded
        ok = state['phase'] == 'ready' and len(state['channels']) == channels
        return ok and all(c['state'] == 'open' for c in state['channels']) and state
    try:
        return wait('node ready', check)
    except SystemExit as error:
        raise SystemExit(f'{error} {json.dumps(last)}')


backup = lambda: adb('shell', 'cat', f'{DATA}/files/ortix-channel-backup.txt', check=False)
# the copy the user finds on the phone: its folder keeps the name the app had up to 8.0.8
FOLDER = '/sdcard/Download/Wallet Ortix'
copies = lambda: sorted(adb('shell', f"ls '{FOLDER}'", check=False).splitlines())


def phone_copy_is(scb, names):
    assert copies() == names, f'the copies on the phone changed: {names} -> {copies()}'
    assert adb('shell', f"cat '{FOLDER}/{names[0]}'") == scb, 'the copy on the phone differs'
    print('OK channel copy still in Download/Wallet Ortix:', len(names), 'file')


prefs = f'{DATA}/shared_prefs/group.io.bluewallet.bluewallet.xml'


def clear_cache_on_launch():
    adb('shell', 'am', 'force-stop', PKG)
    adb('shell', f"sed -i '/clearFilesOnLaunch/d; s#</map>#<boolean name=\"clearFilesOnLaunch\" value=\"true\" /></map>#' {prefs}")
    assert 'clearFilesOnLaunch' in adb('shell', 'cat', prefs)
    adb('shell', f'echo x > {DATA}/cache/marker')
    start()


def same(before, after, what):
    for key in before:
        if before[key] != after[key]:
            raise SystemExit(f'DIFFERENT {what}: {key}\n{json.dumps(before[key], indent=1)}\n{json.dumps(after[key], indent=1)}')
    print(f'OK {what}: {len(after["wallets"])} wallets, addresses, balances, {len(after["channels"])} channels, history')


points = lambda state: sorted(c['point'] for c in state['channels'])
restorable = lambda scb: sorted(ask('verify', scb)['chanPoints'])  # the channels LND finds in a backup


def pay_both_ways(what):
    ask('pay', lncli('addinvoice', '--amt=1000', '--memo=' + what)['payment_request'])
    ours = ask('invoice', 500)
    sh('docker', 'exec', 'ortix-lnd', 'lncli', '--network=regtest', 'payinvoice', '--force', ours)
    print('OK pays and receives', what)


threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', 18999), Handler).serve_forever, daemon=True).start()
adb('root')
adb('wait-for-device')
adb('uninstall', PKG, check=False)
adb('shell', f"rm -rf '{FOLDER}'")  # copies of earlier runs: invented wallets
adb('install', '-g', '-r', OLD)
start()
ask('create', timeout=180)
start()
wait('first start', lambda: ask('dump')['phase'] == 'ready')
address = ask('address')
btc('sendtoaddress', address, '0.01')
btc('-generate', '1')
wait('deposit', lambda: ask('refresh') or ask('dump')['onchain'])
peer = {'name': 'remote', 'pubkey': lncli('getinfo')['identity_pubkey'], 'host': '10.0.2.2:19735'}
ask('open', {'peer': peer, 'amount': 500000})
btc('-generate', '6')
ready(1)
ask('pay', lncli('addinvoice', '--amt=100000', '--memo=coffee')['payment_request'])
before = ready(1)
scb = wait('channel backup', backup)
assert restorable(scb) == points(before), 'the backup is not of this channel'
names = wait('copy on the phone', copies)
assert len(names) == 1
phone_copy_is(scb, names)
print('OK old version:', adb('shell', f"dumpsys package {PKG} | grep versionName"), json.dumps(before['channels']))

# control: what the old version does. The peer is paused, or it would see a node that lost its channels
adb('shell', 'am', 'force-stop', PKG)
adb('shell', f'tar -cpf /data/local/tmp/app.tar -C {DATA} files databases shared_prefs cache')
sh('docker', 'pause', 'ortix-lnd')
clear_cache_on_launch()
wait('control', lambda: ask('dump')['phase'] == 'ready')
lost = ask('dump')
print('control, old version after Clear Cache: node key', 'the same' if lost['pubkey'] == before['pubkey'] else 'changed',
      '| channel backup', 'there' if backup() else 'gone', end=' | ')
ask('refresh', timeout=180)
print('channels left:', len(ask('dump')['channels']))
adb('shell', 'am', 'force-stop', PKG)
adb('shell', f'cd {DATA} && rm -rf files databases shared_prefs cache && tar -xpf /data/local/tmp/app.tar && chcon -R $(stat -c %C {DATA}) {DATA}')  # restorecon drops the app's SELinux categories
sh('docker', 'unpause', 'ortix-lnd')

adb('install', '-g', '-r', NEW)
start()
after = ready(1)
print('new version:', adb('shell', f"dumpsys package {PKG} | grep versionName"))
same(before, after, 'after the update')
assert backup() == scb and restorable(scb) == points(after)
print('OK channel backup identical and valid')
phone_copy_is(scb, names)
assert ask('resave') == 'Download/Wallet Ortix/' + names[0]
phone_copy_is(scb, names)  # written again in the same file, no second copy
assert not adb('shell', "ls '/sdcard/Download/Ortix Wallet' 2>/dev/null", check=False)
pay_both_ways('after the update')
before = ready(1)

clear_cache_on_launch()
after = ready(1)
same(before, after, 'after Clear Cache')
assert backup() == scb and restorable(scb) == points(after)
assert 'No such' in adb('shell', f'ls {DATA}/cache/marker 2>&1', check=False), 'the cache was not cleared'
assert 'name="clearFilesOnLaunch" value="false"' in adb('shell', 'cat', prefs)
print('OK channel backup identical, cache cleared, switch back to off')
phone_copy_is(scb, names)
pay_both_ways('after Clear Cache')
print('ALL OK')
