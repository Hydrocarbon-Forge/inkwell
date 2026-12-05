// Runs both services. With --app it is supervised by the desktop window: it reports
// as JSON lines and stops when the window's pipe closes.
import { createInterface } from 'node:readline';

import { ORIGIN, TOKEN } from './config.mjs';
import { pairingUrl, startServices, T3_ORIGIN } from './launch.mjs';

const forApp = process.argv.includes('--app');
const emit = value => console.log(JSON.stringify(value));

let services;
try {
  services = await startServices();
} catch (error) {
  if (forApp) emit({ error: error.message });
  else console.error(error.message);
  process.exit(1);
}

const stop = () => {
  services.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

if (forApp) {
  emit({ ready: true, docs: ORIGIN, code: T3_ORIGIN, key: TOKEN });
  const input = createInterface({ input: process.stdin });
  input.on('line', async line => {
    if (line !== 'pair') return;
    try {
      emit({ pairUrl: await pairingUrl() });
    } catch (error) {
      emit({ error: error.message });
    }
  });
  input.on('close', stop);
} else {
  console.log(`\nDocs:       ${ORIGIN}/?key=${TOKEN}`);
  try {
    console.log(`Code:       ${await pairingUrl()}`);
  } catch (error) {
    console.error(`Code:       ${error.message}`);
  }
  console.log('\nCtrl-C to stop.');
}
setInterval(() => {}, 1 << 30);
