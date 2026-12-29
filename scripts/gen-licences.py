#!/usr/bin/env python3
"""Writes models/ortixLicences.json, the list and texts shown by the Licenses screen.

Usage: python3 -I scripts/gen-licences.py DELIVERY_PACKAGE_DIR
The package holds the inventories (fonti/*.tsv), the licence texts (licenze/) and the
third-party sources (sorgenti/terze-parti/). Run again when a dependency changes.
"""

import csv
import io
import json
import pathlib
import re
import sys
import tarfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PKG = pathlib.Path(sys.argv[1])
TEXTS = []
COMPONENTS = []


def text_id(text):
    text = text.replace('\r\n', '\n').strip()
    if text not in TEXTS:
        TEXTS.append(text)
    return TEXTS.index(text)


def add(section, name, version, licence, text=None):
    component = {'section': section, 'name': name, 'version': version, 'licence': licence}
    if text:
        component['text'] = text_id(text)
    COMPONENTS.append(component)


def shipped(name):
    return (PKG / 'licenze' / name).read_text(errors='replace')


def from_archive(prefix, *names):
    """Licence files at the top of a source archive in sorgenti/terze-parti."""
    archive = next(p for p in sorted((PKG / 'sorgenti' / 'terze-parti').iterdir()) if p.name.startswith(prefix))
    with tarfile.open(archive) as tar:
        found = {m.name.split('/', 1)[1]: m for m in tar if m.isfile() and m.name.count('/') == 1}
        return '\n\n'.join(tar.extractfile(found[n]).read().decode(errors='replace') for n in names)


GPL3 = shipped('componenti/GPL-3.0.txt')
LGPL3 = shipped('componenti/LGPL-3.0.txt')
APACHE = shipped('componenti/openssl-Apache-2.0.txt')
MIT = """MIT License

Copyright (c) the authors of the component

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""
BSD = """BSD License

Copyright (c) the authors of the component

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE."""
BOUNCY = MIT.replace('MIT License', 'Bouncy Castle Licence').replace(
    'the authors of the component', 'The Legion of the Bouncy Castle Inc. (https://www.bouncycastle.org)'
)
CC0 = shipped('componenti/CC0-1.0.txt')
ISC = """ISC License

Copyright (c) the authors of the component

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE."""

# The app and the code with a copyleft licence first: they are why the whole is GPL-3.
add('App', 'Ortix Wallet', '', 'GPL-3.0 (whole app)', GPL3)
add('App', 'BlueWallet (code of the app)', '', 'MIT', shipped('componenti/wallet-ortix-e-BlueWallet-MIT.txt'))
add('App', 'Tangem SDK core', '3f3599b', 'MIT', shipped('componenti/tangem-sdk-MIT.txt'))
add('GPL and LGPL', 'Tor (libtor, built with GPL parts)', '0.4.9.18', 'GPL-3.0', GPL3 + '\n\n' + shipped('componenti/tor.txt'))
add('GPL and LGPL', 'equix, hashx (in Tor)', '0.4.9.18', 'LGPL-3.0', LGPL3)
add('GPL and LGPL', 'tor-android', '0.4.9.18.1', 'BSD-3-Clause', shipped('componenti/tor-android.txt'))
add('GPL and LGPL', 'LND (liblnd)', '0.21.2, hsjoberg/lnd@3a70753a', 'MIT', shipped('componenti/lnd-MIT.txt'))
add('GPL and LGPL', 'breez/refcount (in LND)', 'djkazic/breez 0.0.8', 'GPL-3.0', shipped('go/github.com_breez_breez.txt'))
add('GPL and LGPL', 'kbls', '1.0.3', 'GPL-3.0', GPL3)

add('Native libraries', 'OpenSSL (in Tor)', '3.5.10', 'Apache-2.0', APACHE)
for name, version, licence, file in [
    ('libevent', '', 'BSD-3-Clause', 'libevent'),
    ('zstd', '', 'BSD-3-Clause', 'zstd'),
    ('zlib', '', 'Zlib', 'zlib'),
]:
    add('Native libraries', name + ' (in Tor)', version, licence, shipped(f'componenti/{file}.txt'))
for name, version, licence, prefix, files in [
    ('Hermes', '260318099.0.5', 'MIT', 'hermes', ['LICENSE']),
    ('folly', '2024.11.18.00', 'Apache-2.0', 'folly', ['LICENSE']),
    ('fmt', '12.1.0', 'MIT', 'fmt', ['LICENSE']),
    ('glog', '0.3.5', 'BSD-3-Clause', 'glog', ['COPYING']),
    ('double-conversion', '1.1.6', 'BSD-3-Clause', 'double-conversion', ['LICENSE']),
    ('fast_float', '8.0.0', 'MIT, Apache-2.0 or BSL-1.0', 'fast_float', ['LICENSE-MIT']),
    ('fbjni', '0.7.0', 'Apache-2.0', 'fbjni', ['LICENSE']),
    ('Fresco', '3.7.0', 'MIT', 'fresco', ['LICENSE']),
    ('realm-core', 'cccb3ca9', 'Apache-2.0', 'realm-core-cccb', ['LICENSE', 'THIRD-PARTY-NOTICES']),
    ('OpenSSL (in realm)', '3.3.1', 'Apache-2.0', 'openssl', ['LICENSE.txt']),
]:
    add('Native libraries', name, version, licence, from_archive(prefix, *files))
add('Native libraries', 'Boost', '1.83.0', 'BSL-1.0', shipped('componenti/BSL-1.0.txt'))
add('Native libraries', 'libc++ (Android NDK)', '30.0.16248370', 'Apache-2.0 with LLVM exception', shipped('componenti/LLVM-exception.txt'))

# Fonts keep their copyright and licence in the metadata of the font files.
for name, licence in [
    ('Entypo font', 'CC-BY-SA-4.0, https://creativecommons.org/licenses/by-sa/4.0/'),
    ('Font Awesome Free fonts', 'OFL-1.1 (icons CC-BY-4.0), https://fontawesome.com/license/free'),
    ('Ionicons font', 'MIT'),
    ('Material Design Icons font', 'Apache-2.0, https://pictogrammers.com/docs/general/license/'),
    ('Material Icons font', 'Apache-2.0'),
]:
    add('Fonts', name, '', licence)


def rows(name):
    with (PKG / 'fonti' / name).open() as f:
        return list(csv.DictReader(f, delimiter='\t', quoting=csv.QUOTE_NONE))


# Go modules inside liblnd: the licence files of each module zip, else the one collected in licenze/go
def go_text(zipped, path):
    with zipfile.ZipFile(io.BytesIO(zipped)) as z:
        names = [n for n in z.namelist() if re.fullmatch(r'.*@[^/]+/(LICEN[CS]E|COPYING|NOTICE)[^/]*', n, re.I)]
        if names:
            return '\n\n'.join(z.read(n).decode(errors='replace') for n in sorted(names))
    return (PKG / 'licenze/go' / (path.replace('/', '_') + '.txt')).read_text(errors='replace')


with tarfile.open(PKG / 'sorgenti/moduli-go.tar') as tar:
    modules = sorted(
        (m.name[len('gomod/') : -len('.zip')], tar.extractfile(m).read()) for m in tar if m.name.endswith('.zip')
    )
for module, zipped in modules:
    path, version = module.rsplit('@', 1)
    text = go_text(zipped, path)
    if 'GNU LESSER GENERAL PUBLIC' in text.upper() or 'LGPLv3' in text:
        licence = 'LGPL-3.0 with static linking exception'
    elif 'GNU GENERAL PUBLIC LICENSE' in text.upper() and 'MOZILLA' not in text.upper():
        licence = 'GPL-3.0'
    elif 'Mozilla Public License' in text:
        licence = 'MPL-2.0'
    elif 'Apache License' in text:
        licence = 'Apache-2.0'
    elif 'Redistribution and use' in text:
        licence = 'BSD'
    elif 'Permission is hereby granted' in text:
        licence = 'MIT'
    elif 'Permission to use, copy, modify' in text:
        licence = 'ISC'
    elif 'CC0' in text or 'public domain' in text.lower():
        licence = 'CC0-1.0 / public domain'
    else:
        licence = 'see text'
    add('Go modules (in LND)', path, version, licence, text)


def standard(licence):
    low = licence.lower()
    if 'general public' in low:
        return GPL3
    if 'mpl-2.0' in low:
        return shipped('componenti/MPL-2.0.txt')
    if 'apache' in low:
        return APACHE
    if 'bouncy' in low:
        return BOUNCY
    if re.search(r'\bmit\b', low):
        return MIT
    if re.search(r'\bisc\b', low):
        return ISC
    if 'bsd' in low:
        return BSD
    if low == 'wtfpl':
        return 'DO WHAT THE FUCK YOU WANT TO PUBLIC LICENSE, Version 2\n\n0. You just DO WHAT THE FUCK YOU WANT TO.'
    if 'public domain' in low:
        return 'Public domain, as declared by the author of the package.'
    if 'cc0' in low:
        return CC0
    raise SystemExit(f'no standard text for the licence "{licence}"')


for row in rows('java.tsv'):
    add('Java and Kotlin libraries', f"{row['gruppo']}:{row['artefatto']}", row['versione'], row['licenza_dichiarata'], standard(row['licenza_dichiarata']))

# npm production packages: more than what ends up in the APK, on the safe side
for row in rows('npm.tsv'):
    path = row['percorso']
    name = path.rsplit('node_modules/', 1)[-1]  # the vendored ones are in blue_modules/
    file = PKG / 'licenze/npm' / f"{name.replace('/', '_')}@{row['versione']}.txt"
    licence = row['licenza']
    package = ROOT / path / 'package.json'
    if not licence and package.exists():
        info = json.loads(package.read_text())
        old = info.get('licenses')
        licence = info.get('license') or (' / '.join(x.get('type', '') for x in old) if isinstance(old, list) else '')
    text = file.read_text(errors='replace') if file.exists() else None
    if not text and not licence:
        print('no licence declared and no file:', name, row['versione'])
        licence = 'not declared'
        text = f'The package declares no license and carries no license file: https://www.npmjs.com/package/{name}'
    text = text or standard(licence)
    add('JavaScript packages', name, row['versione'], licence or 'not declared', text)

out = ROOT / 'models' / 'ortixLicences.json'
out.write_text(json.dumps({'components': COMPONENTS, 'texts': TEXTS}, ensure_ascii=False, separators=(',', ':')) + '\n')
missing = [c['name'] for c in COMPONENTS if 'text' not in c and c['section'] != 'Fonts']
print(len(COMPONENTS), 'components', len(TEXTS), 'texts', out.stat().st_size, 'bytes; without text:', len(missing), missing[:100])
