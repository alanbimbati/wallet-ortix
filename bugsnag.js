import Bugsnag from '@bugsnag/react-native';
import DefaultPreference from 'react-native-default-preference';

const GROUP_IO_BLUEWALLET = 'group.io.bluewallet.bluewallet';
const DO_NOT_TRACK_KEY = 'donottrack';

(async () => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const doNotTrack = await DefaultPreference.get(DO_NOT_TRACK_KEY);
    if (doNotTrack === '1') return;

    // Wallet Ortix: crash reports would go to BlueWallet's Bugsnag account, so they stay off in this fork.
    if (doNotTrack !== 'ortix') return;
    Bugsnag.start();
  } catch (error) {
    // Never let analytics setup crash the app.
    console.error('Failed to initialize Bugsnag:', error);
  }
})();
