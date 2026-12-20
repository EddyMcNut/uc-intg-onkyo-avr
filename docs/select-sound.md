# Select Dolby Volume, Audyssey Dynamic Volume and Late Night

This integration offers a 'select' entity for each of these sound settings. It also shows the current setting.

| Select                  | Options                   |
| ----------------------- | ------------------------- |
| Dolby Volume            | Off, Low / On, Mid, High  |
| Audyssey Dynamic Volume | Off, Light, Medium, Heavy |
| Late Night              | Off, Low / On, High, Auto |

Music Optimizer, Cinema Filter, Audyssey Dynamic EQ and Loudness Management are only on or off, so those are [switch entities](./switch.md#sound-setting-switches).

**Main zone only.**

The Late Night options follow what is playing:

| Playing              | Options                   |
| -------------------- | ------------------------- |
| Dolby Digital (Plus) | Off, Low, High            |
| Dolby TrueHD         | Off, On, Auto             |
| Anything else        | Off, Low / On, High, Auto |

Dolby Atmos is in the last row: it can be carried by Dolby Digital Plus or by Dolby TrueHD, and the AVR does not report which one. There, _Low_ and _High_ are for Dolby Digital Plus, _On_ and _Auto_ for Dolby TrueHD.

An option you saved in an activity keeps working, whatever is playing.

Which settings work depends on your AVR model. The select shows a new option once the AVR confirmed it. If it stays empty, your AVR does not support the setting, or not for what is playing now.

Instead of the selects, you can also use the [simple commands](generated-simplecommands.md) that start with `DOLBY_VOLUME_`, `AUDYSSEY_DYNAMIC_VOLUME_` and `LATE_NIGHT_`.

If not needed, you can disable each select entity separately during (re)configuration of the integration: on the last page of the manual configuration, choose _No_ (default: _Yes_) for:

- _Create Dolby Volume select entity?_
- _Create Audyssey Dynamic Volume select entity?_
- _Create Late Night select entity?_
