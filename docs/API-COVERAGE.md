# Hub API

The app uses the [official HTTP API](https://github.com/UnexpectedMaker/um_smart_usb_hub_6/blob/main/docs/rest_api.md) of the hub.

| Endpoint | Used for |
|---|---|
| `GET /api/hub` | Measurements, firmware version and MAC address |
| `GET /api/ports` | The state of all ports |
| `POST /api/port` | Switching one port |
| `POST /api/hub/ports` | Switching all ports |
| `POST /api/identify` | Flashing a port light |
| `GET /api/settings/schema` | Reading the settings, before and after a change |
| `POST /api/settings` | Power modes and the Apply hub settings card |
| `GET /api/schedules` | Exporting schedules |
| `POST /api/schedules` | Importing schedules |
| `POST /api/theme`, `GET /api/status` | Setting the theme, and checking that it changed |
| `POST /api/location/detect` | Detecting the location |

The hub answers with HTTP 200 even when it ignores a change. The app therefore checks the result of each change to a port, setting, schedule or theme, and reports an error when the hub did not apply it.

Not used: `GET /api/ports/{n}` and `GET /api/ports/{n}/schedule`, because `GET /api/ports` already contains the same data for all ports in one request.
