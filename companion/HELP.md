# Master Rack

Control [Master Rack](https://masterrackaudio.com), the live VST3 plugin host, from Bitfocus Companion: select racks, open plugins, mute and bypass, recall macros, press User Keys, and turn the selected plugin's parameters with the knobs of a Stream Deck + / Stream Deck + XL.

## Setup

1. Open Master Rack on the computer that runs your plugins.
2. In Companion, add a connection with this module.
3. Set **IP** to that computer's address on your network (e.g. `192.168.1.50`), or `127.0.0.1` when Companion runs on the same computer. Master Rack shows the address to use in **SETTINGS > NETWORK**, where you can also choose which network it answers on when the computer has more than one.
4. Leave **Port** at `9898` unless you changed it in Master Rack (SETTINGS > NETWORK).
5. The connection turns green as soon as Master Rack answers.

## Racks

Every rack option accepts a **number** (1 = the first rack), **G1-G8** for a group, a **name** (exact, the start of it, or a part of it - any case) or **selected**. Variables can be used.

**Follow the console:** create a Companion **trigger** on the variable of your console module that holds the selected channel (for example the X32/M32 module), with the action **Rack: Select** and that variable in *Rack*. Use **Add to the number** = 1 if the console counts channels from 0. Naming the racks like the console channels and putting the channel *name* variable in *Rack* also works.

## Actions

- **Rack:** Select (optionally showing the STRIP page), Next / Previous, Mute, Bypass, Set / Adjust Input and Output Gain (adjust is relative, for a knob), A/B Bank
- **Plugin:** Open a slot (shows it on the STRIP page; the knobs follow it), Open the last opened plugin of a rack, Next / Previous plugin in the rack, Bypass a slot
- **Page:** Show PAGE 1, PAGE 2, STRIP, SHOW, ROUTING, SETTINGS or the CPU monitor
- **Macro:** Recall (number or name), Next, Previous, Undo Recall
- **User Key:** Press one of the 16 User Keys (as its button or F key)
- **Tempo:** Tap, Set BPM, Adjust BPM
- **Knob:** Turn (relative), Set Value, Reset to Default, Learn, Page (next / previous / number), Forget the learned knobs of the plugin

On / Off / Toggle actions default to Toggle.

## Knobs on the selected plugin (Stream Deck +)

Six knobs control the plugin shown on Master Rack's STRIP page (the selected one, or the rack's first plugin). Each plugin has **its own knob map**, kept by Master Rack and used for every copy of that plugin in every rack and session:

1. Press a knob (preset **Knob N on the selected plugin**): its display shows *LEARN*.
2. Touch a control in the plugin's editor: it is now on that knob. Press again to cancel.

A plugin without a learned map uses its own parameters in order. More than six: **Knob: Page** (presets *Next / Previous knob page*). The same can be done in Master Rack: plugin menu > *Stream Deck knobs*.

Turning moves the parameter 1 % per step (change it in the action); a switch or list parameter moves one position per step.

## Feedbacks

Connected, Rack colour (the rack's own colour), Rack is selected / muted / bypassed / on bank B, Plugin is bypassed, Macro is current, User Key is on, Knob is learning / has a parameter, Program is locked, CPU load over a value.

## Variables

- `connection`, `selected_rack`, `selected_rack_name`, `selected_plugin`, `selected_slot`
- `snapshot_number` (current macro number), `snapshot_name` (current macro name), `bpm`, `cpu`, `cpu_peak`, `dropouts`, `locked`
- `knob_plugin`, `knob_page`, `knob_pages`, `knob_1_name` .. `knob_6_name`, `knob_1_value` .. `knob_6_value`, `knob_1_percent` .. `knob_6_percent`
- `touch_name`, `touch_value` (the last control touched, as Master Rack's TOUCH shows it)
- `user_key_1` .. `user_key_16` (labels)
- per rack: `rack_N_name`, `rack_N_mute`, `rack_N_bypass`, `rack_N_input_gain`, `rack_N_output_gain`, `rack_N_plugins`

## Presets

Racks (select, with the rack's colour and name), Selected rack (mute, bypass, next, previous), Knobs (Stream Deck +: six knobs, plugin name with knob page, pages, next / previous plugin), Macros, User Keys, Tap tempo and CPU.

## Support

support@masterrackaudio.com
