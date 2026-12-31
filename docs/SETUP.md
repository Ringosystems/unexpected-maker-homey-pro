# Setup

## Add your hub and ports

Add the hub first, and then its ports.

1. Connect the hub to your Wi-Fi with its own setup page, if you have not done so yet.
2. In the Homey app, add a new device, choose **Unexpected Maker**, and then **Smart USB Hub**.
3. Homey searches your network. Add your hub when it is found. It shows the total power, temperature, humidity and Wi-Fi signal, and has the Flow cards that control all ports together.
4. Add a new device again, and now choose **USB Port**. Select the ports you want to use and add them.
5. Give each port the name of what is plugged into it.

You can add more ports later. Ports you already added are not listed again. If you choose **USB Port** before the hub was added, Homey asks you to add the hub first.

## Device settings

These settings are shared by the hub and all of its ports. Change them on one device and the others follow.

| Setting | Use |
|---|---|
| Update interval | How often Homey reads the hub: 5 to 300 seconds, normally 10. Something plugged in or unplugged is noticed at the next update. |
| Fixed address | Leave this empty. Only enter an IP address or hostname when the hub is on another network. |

## Update the firmware of the hub

Homey looks for new firmware once a day. To look right away, open the settings of the **Smart USB Hub** device, go to **Maintenance actions** and choose **Check for firmware updates**.

1. Open the **Smart USB Hub** device. **Firmware** shows the installed version and, when there is an update, the new version. **Update available** then says yes.
2. Press **Install update**. The hub and its ports are unavailable until it is finished.
3. Homey tells you in the Timeline whether it worked.

The hub restarts, so everything plugged into it loses power for a moment. Homey turns the ports that were on back on. Make sure that nothing is being saved to a USB drive, and keep the hub powered during the update.

Homey compares the SHA-256 hash of the download with the one shown on the official release. It installs nothing when they differ, or when no hash is published.

If the update is interrupted, the hub keeps its current firmware and you can try again. If the hub does not come back, disconnect it from power and connect it again. As a last resort, install the firmware with a USB cable, as Unexpected Maker describes.

## Homey does not find the hub

1. Check that the hub has power and is connected to Wi-Fi. Its web page should open at `http://usb-hub.local`.
2. Search again in Homey.
3. If the hub is on another network or VLAN, enter its IP address or hostname on the same screen. Homey remembers that address, so give the hub a fixed IP address in your router. Homey must be able to reach the hub on TCP port 80.

## A device is unavailable

Homey marks a device as unavailable after several missed replies in a row, and keeps trying. The device comes back by itself, also when the hub has a new IP address. If it stays unavailable:

- Check that the web page of the hub opens.
- Check **Fixed address** in the device settings. When it is filled in, Homey does not search for the hub.

## A warning about missing power

The hub reports that its power supply is not connected. It can then run from your computer, but the ports can not deliver power. Connect the power adapter.

## Older hub firmware

| Firmware | What to expect |
|---|---|
| 2.3.0 or later | Everything works. |
| 2.1.0 to 2.2.x | The hub is recognised by its network name. If you changed that to a name without "usb-hub", enter the address yourself. A hub on another network can not be added. |
| Before 2.1.0 | As above, and flashing a port light does not work. |
| 1.1.0 or earlier | As above, and the power mode "On while a device is plugged in" does not work. |
