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

Which settings work depends on your AVR model. During setup, the integration asks the AVR which of these settings it has and creates only those select entities, just like the [sound setting switches](./switch.md#which-switch-entities-are-created). The select shows a new option once the AVR confirmed it. If it stays empty, the AVR cannot use the setting for what is playing now.

#### Which switch entities are created

Which settings work depends on your AVR model: an AVR with Dirac, for example, usually has no Audyssey. The integration therefore asks the AVR which of these settings it has, and creates a switch entity only for those. A switch entity never disappears by itself, only when you choose _No_.

On the last page of the manual configuration, choose for each switch entity:

| Choice                  | Meaning                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| ✨ Auto (default)       | not known yet: no switch entity until the AVR reports the setting |
| ✅ Yes (AVR discovered) | the AVR has the setting: the switch entity is created             |
| 🚫 No (AVR discovered)  | the AVR does not have the setting: no switch entity               |
| Yes                     | your choice: the switch entity is always created                  |
| No                      | your choice: no switch entity                                     |

With _Auto_, the integration asks the AVR during setup; the AVR must be switched ON for this. If it is in standby or cannot be reached, the setting stays on _Auto_: as soon as the AVR reports a value for it, the integration stores _✅ Yes (AVR discovered)_ and creates the switch entity.

The _AVR discovered_ choices are only in the list while they are the current value. An answer of the AVR is kept: to let the integration ask again, choose _Auto_.

![](/screenshots/configure-toggles.png)

#### How a switch shows its setting

After a change the integration asks the AVR for the setting once, so the switch always shows what the AVR really uses, also when the AVR does not accept the change.

Some AVRs remember a setting per input source, so a switch can change by itself when you select another input.

A switch shows the state _unknown_ while the AVR cannot use the setting, for example in Pure Direct.

Instead of the selects, you can also use the [simple commands](generated-simplecommands.md) that start with `DOLBY_VOLUME_`, `AUDYSSEY_DYNAMIC_VOLUME_` and `LATE_NIGHT_`.

On the last page of the manual configuration, choose for each select entity _✨ Auto_ (default), _Yes_ or _No_; the choices are explained at the [sound setting switches](./switch.md#which-switch-entities-are-created):

- _Create Dolby Volume select entity?_
- _Create Audyssey Dynamic Volume select entity?_
- _Create Late Night select entity?_
