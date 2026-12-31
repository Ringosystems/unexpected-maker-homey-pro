# Unexpected Maker for Homey Pro

Controls the six-port Smart USB Hub by Unexpected Maker from Homey Pro, over your local network.

- Add the hub, and each USB port you want to use, as its own device.
- Switch ports, power-cycle them, and see their power, current and voltage.
- Start Flows when something is plugged in or unplugged.
- Check for new hub firmware, and install it over Wi-Fi.
- Hubs are found automatically, and found again when their IP address changes.

## Flow cards

The app adds 16 Flow cards. [Flows](docs/FLOWS.md) explains them and has examples.

**USB Port**

- **When** A device was plugged in
- **When** The device was unplugged
- **And** A device is / is not plugged in
- **Then** Power-cycle, with 1 to 120 seconds off
- **Then** Set the power mode
- **Then** Flash the port light

**Smart USB Hub**

- **When** New firmware is available
- **Then** Turn all ports on
- **Then** Turn all ports off
- **Then** Power-cycle all ports
- **Then** Set which ports turn on at startup
- **Then** Detect the location and time zone
- **Then** Set the web page theme
- **Then** Export the schedules
- **Then** Import schedules (Advanced Flow only)
- **Then** Apply hub settings (Advanced Flow only)

Homey adds its own cards for turning a port on and off, for its power, current and voltage, and for the overcurrent alarm.

## Requirements

- Homey Pro with Homey 12.9.0 or later.
- A Smart USB Hub on the same network. Firmware 2.3.0 or later is recommended. Older firmware works with limits, see [Setup](docs/SETUP.md#older-hub-firmware).

## Install from source

You need [Node.js](https://nodejs.org/) 22 or later.

```sh
npm install --global homey
homey login
homey select
homey app install
```

Run the last command in this folder. Then add the hub and its ports in the Homey app, as described in [Setup](docs/SETUP.md).

## Good to know

- The hub has no password or encryption. Anyone on your network can control it, so only use it on a network you trust, and never open it to the internet.
- Once a day Homey asks GitHub whether there is new firmware. You can turn this off in the settings of the hub.
- A port supplies at most 5 V at 680 mA (3.4 W). A stronger power adapter does not change that.
- Deleting a device in Homey does not switch off the port or change the schedules on the hub.

## Documentation

- [Features and Flows](docs/Features-and-Flows.pdf): an illustrated overview with five example Flows (PDF, 3 pages)
- [Setup](docs/SETUP.md): adding devices, and what to do when something does not work
- [Flows](docs/FLOWS.md): all Flow cards, with examples
- [Hub API](docs/API-COVERAGE.md): which parts of the hub's API the app uses
- [Development](docs/DEVELOPER.md): how the code is organised and tested

## Credits and licence

The code is available under the [MIT licence](LICENSE).

The product images and icons were made from the case, circuit board and logo files that Unexpected Maker publishes in [um_smart_usb_hub_6](https://github.com/UnexpectedMaker/um_smart_usb_hub_6) under CERN-OHL-S v2. The name and logo belong to Unexpected Maker. They are used with permission and are not covered by the MIT licence. This app is made by RingoSystems and is not an official product of Unexpected Maker or Athom.
