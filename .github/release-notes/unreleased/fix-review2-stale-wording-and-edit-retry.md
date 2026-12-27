## Behaviour changes

- The `continuous` terminal agent now uses your `largeChangeLines` for the large-change protection, as the editor does.
- The terminal agent's Edit and MultiEdit, and the new text of a Write over an existing file, now count towards the large-change protection, so a large change asks first.

## Fixes

- Settings and the safety shield show the new large-change limit after you save config.yaml, without reloading the window.
