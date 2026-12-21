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

Which settings work depends on your AVR model. During setup, the integration asks the AVR which of these settings it has and creates only those select entities, just like the [sound setting switches](./switch.md#not-every-avr-has-all-settings). The select shows a new option once the AVR confirmed it. If it stays empty, the AVR cannot use the setting for what is playing now.

Instead of the selects, you can also use the [simple commands](generated-simplecommands.md) that start with `DOLBY_VOLUME_`, `AUDYSSEY_DYNAMIC_VOLUME_` and `LATE_NIGHT_`.

On the last page of the manual configuration, choose for each select entity _✨ Auto_ (default), _Yes_ or _No_; the choices are explained at the [sound setting switches](./switch.md#choose-which-switch-entities-are-created):

- _Create Dolby Volume select entity?_
- _Create Audyssey Dynamic Volume select entity?_
- _Create Late Night select entity?_
