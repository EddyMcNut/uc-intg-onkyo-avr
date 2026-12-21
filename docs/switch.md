## Switches and toggles

| Goal                                              | How                                                                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A sound setting on a page of your Remote          | Add the [switch entity](#sound-setting-switches) to the page                                                          |
| Power, mute or a sound setting in an **activity** | **Include the AVR entity in the activity**, then [add a toggle widget](#add-a-toggle-to-an-activity) that controls it |

In both cases the entity must first be added to your Remote. New entities, like the sound setting switches, are not added automatically: in the Web Configurator, go to `Integrations`, select this integration and add the entity if it is not in the list yet.

### Sound setting switches

These switch entities turn a sound setting of your AVR on or off, and show its current setting:

- Music Optimizer
- Cinema Filter
- Audyssey Dynamic EQ
- Loudness Management

Dolby Volume, Audyssey Dynamic Volume and Late Night have more than two options, so those are [select entities](./select-sound.md).

**Main zone only.**

#### Which switch entities are created

Which settings work depends on your AVR model: an AVR with Dirac, for example, usually has no Audyssey. The integration therefore asks the AVR which of these settings it has, and creates a switch entity only for those. A switch entity never disappears by itself, only when you choose _No_.

On the last page of the manual configuration, choose for each switch entity:

- _Create Music Optimizer switch entity?_
- _Create Cinema Filter switch entity?_
- _Create Audyssey Dynamic EQ switch entity?_
- _Create Loudness Management switch entity?_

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

### Add a toggle to an activity

A **toggle** is a widget of the Remote itself (firmware 2.15.0 or higher): it shows whether something is on, and changes it when you tap it. You don't have to change anything in the setup of this integration.

1. Open the activity in the Web Configurator
2. **Add the entity to the included entities of the activity.** Unlike a sensor or a select, a toggle can only use entities that are included in the activity
3. Go to the user interface of the activity, add a toggle widget to a page and select the entity
4. For mute, select the feature `mute`; without a feature, the toggle switches power

The entities included in an activity, here the sound setting switches:

![](/screenshots/switch-entities.png)

| Toggle        | Entity                                                                  | Feature  |
| ------------- | ----------------------------------------------------------------------- | -------- |
| Power         | the AVR (media player 🎵) of the zone                                   | `on_off` |
| Mute          | the AVR (media player 🎵) of the zone                                   | `mute`   |
| Sound setting | one of the [sound setting switches](#sound-setting-switches), main zone | `on_off` |

Power and mute work for every zone: select the AVR entity of the zone you want to control.

A toggle shows the state of its label: the toggle _Mute_ is on while the AVR is muted.

![](/screenshots/toggle-power.png)

![](/screenshots/toggle-mute.png)

![](/screenshots/toggle-late-night.png)

### Simple commands

Instead of the sound setting switches, you can also use simple commands in your activities:

- MUSIC_OPTIMIZER_ON, MUSIC_OPTIMIZER_OFF
- CINEMA_FILTER_ON, CINEMA_FILTER_OFF
- AUDYSSEY_DYNAMIC_EQ_ON, AUDYSSEY_DYNAMIC_EQ_OFF
- LOUDNESS_MANAGEMENT_ON, LOUDNESS_MANAGEMENT_OFF
