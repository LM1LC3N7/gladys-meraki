// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container.
// -----------------------------------------------------------------------------

import { ACTIONS } from './constants.js';

export function registerHandlers(gladys, app, logger) {
  gladys.onScanRequest(() => app.scan());
  gladys.onDeviceCreated((device) => app.deviceCreated(device));
  gladys.onDeviceUpdated((device) => app.deviceCreated(device));
  gladys.onDeviceDeleted((device) => app.deviceDeleted(device));

  // Every feature is read only: a value sent by Gladys is refused, nothing
  // reaches the Dashboard.
  gladys.onSetValue(async (device, feature, value) => {
    try {
      return await app.setValue(device, feature, value);
    } catch (err) {
      logger?.warn(`Meraki: ${feature?.external_id} is read only`);
      throw err;
    }
  });

  // Configuration screen button.
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());

  // Configuration saved by the user.
  gladys.onConfigUpdated((config) => app.configUpdated(config));

  // Connection lifecycle (also after every reconnection to Gladys). A failed
  // getConfig() is tried again, spaced, without end (src/app.js).
  gladys.on('connected', async () => {
    try {
      await app.connectedWith(() => gladys.getConfig());
    } catch (err) {
      logger?.error('Meraki: start failed', err);
    }
  });
}
