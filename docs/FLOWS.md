# Flows

## USB Port

| Kind | Card | Notes |
|---|---|---|
| When | A device was plugged in | Noticed at the next update, normally within 10 seconds. |
| When | The device was unplugged | |
| And | A device is / is not plugged in | |
| Then | Power-cycle | Turns the port off for 1 to 120 seconds and back on. |
| Then | Set the power mode | Manual, on when the hub starts, or on while a device is plugged in. |
| Then | Flash the port light | Helps you find the port on the hub. |

Homey adds its own cards for turning a port on and off, for power, current and voltage, and for the overcurrent alarm.

## Smart USB Hub

| Kind | Card | Notes |
|---|---|---|
| When | New firmware is available | Starts once for every new version, with the version as a tag. |
| Then | Turn all ports on | Also affects ports you did not add to Homey. |
| Then | Turn all ports off | Also affects ports you did not add to Homey. |
| Then | Power-cycle all ports | Ports that are off stay off. |
| Then | Set which ports turn on at startup | The chosen ports also turn on right away. |
| Then | Detect the location and time zone | The hub contacts an internet service for this. |
| Then | Set the web page theme | |
| Then | Export the schedules | Creates a tag with the schedules. |
| Then | Import schedules | Only in Advanced Flow. Replaces all schedules of all ports. |
| Then | Apply hub settings | Only in Advanced Flow. Wi-Fi settings are refused, because a mistake would disconnect the hub. |

## How power-cycling works

- A port that is off stays off, and the card reports an error.
- For up to 5 seconds without power, the Flow waits until the power is back. For longer, the Flow continues and Homey turns the port on in the background.
- If turning the port on fails, Homey keeps trying, also after the app or Homey restarts. If it takes long, you get a notification.
- Switching the port yourself in the meantime cancels the power-cycle.

## Examples

**Restart a device that stopped responding.** When a Flow of yours notices that the device no longer responds, then **Power-cycle** its port with 5 seconds off. Do not do this with storage such as a USB drive, because it can lose data.

**Turn chargers off at night.** When it is 23:00, then **Turn off** the port of the charger.

**Get a warning.** When the overcurrent alarm of a port turns on, then send a notification.

**Back up the schedules.** When it is the first day of the month, then **Export the schedules**, and then send the tag to yourself. To restore them, paste the text into **Import schedules**.
