# Development

A Homey Apps SDK v3 app in plain JavaScript, without runtime dependencies.

## Commands

```sh
npm install          # development tools only
npm run check        # lint, type check and tests
homey app validate   # add --level publish or --level verified for the store
homey app run        # run on your Homey with live logs
```

`app.json` is generated from `.homeycompose/` and the `driver.compose.json` files. Do not edit it. It must exist before the Homey CLI can run, so keep it in version control.

## Structure

| Path | Purpose |
|---|---|
| `app.js` | Registers the Flow cards |
| `lib/HubManager.js` | Finds hubs and owns one connection per hub |
| `lib/HubConnection.js` | Polling, switching, power-cycling and settings of one hub |
| `lib/HubClient.js` | HTTP requests, with a time limit on each |
| `lib/FirmwareUpdater.js` | Checks for new firmware, and installs it when the user asks |
| `lib/FirmwareReleases.js` | Finds, downloads and verifies the published firmware |
| `lib/firmwareImage.js` | Takes the app out of the published file, and checks it |
| `lib/firmwareUpload.js` | Sends the app to the hub over Wi-Fi |
| `lib/parse.js` | Checks and converts the replies of the hub |
| `lib/HubDevice.js`, `lib/HubDriver.js` | Shared code of both drivers, including pairing |
| `drivers/hub`, `drivers/port` | What is specific to the hub and to a port |

## Decisions worth knowing

- **A hub is identified by its MAC address.** Its name and IP address can change. Firmware before 2.3.0 does not report the MAC address, so the app then asks Homey's ARP table.
- **All devices of a hub share one connection.** Requests run one at a time. This limits the load on the hub, and a poll can not overwrite a switch action with older data.
- **The hub is found with mDNS-SD** (`_http._tcp`). Firmware 2.3.0 and later adds `vendor` and `model` TXT records. For older firmware the app matches the name, and then checks the API before it offers the hub.
- **Power-cycles are saved** in the app settings before the power goes off. After a restart the app still turns the port back on.
- **Firmware is verified by hash, not by signature.** Unexpected Maker does not sign its releases. The app compares the download with the SHA-256 hash that GitHub publishes for the release, and has the hashes of the releases up to 2.3.0 built in. This does not protect against a malicious release by someone who takes over the GitHub account.
- **Homey's own device updates page is not used**, because it only supports Zigbee, Z-Wave and Matter. The hub shows its updates on its own device page until Homey allows this for Wi-Fi devices, which is requested in [homey-apps-sdk-issues #507](https://github.com/athombv/homey-apps-sdk-issues/issues/507).
- **Units:** the hub reports mA and mW, and the app converts them to A and W. A missing measurement becomes empty, never zero.

## Tests

`tests/support/MockHub.js` is an HTTP server that imitates the firmware, including its habit of ignoring invalid changes. `tests/support/homey.js` imitates the parts of the SDK that the app uses. No Homey or hub is needed.

Check on real hardware before a release:

1. Find and add a hub and some ports, also by entering an address.
2. Switch a port in Homey and on the web page of the hub, and compare both.
3. Plug in and unplug a device, and check that the Flow cards start.
4. Power-cycle for 3 and for 30 seconds. Restart the app during the 30 seconds.
5. Take the hub off the network for a minute, and give it another IP address.
6. Put older firmware on the hub with a USB cable and update it from Homey. Compare the ports and settings before and after. Repeat it, and disconnect the hub from the network halfway.
7. Export the schedules, import them, and check them on the web page of the hub.
