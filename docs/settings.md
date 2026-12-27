# Settings

Open Settings with **⌘,**, the macOS Settings menu item or the sliders beside the theme button. These work on Board and Schematic. On Board you can also open the command palette with **⌘K**, type **Settings** and press **Enter**.

Use **←** and **→** on the tabs, **Tab** to move through controls and **Esc** to close. Opening Settings cancels an unfinished board drag. If you open Settings while typing in Specs, even through Find, the edit stays in the field. Closing Settings restores focus. Press **Enter** to apply the edit or **Esc** to discard it.

## General

Changes apply immediately. The desktop app saves preferences in `~/.config/pancb/settings.json`. On load it ignores unknown keys and replaces each invalid value with that preference’s default. Valid settings, including an automatic update opt-out, survive. Saving rejects invalid changes and writes only known preferences. Preferences stay with the user across projects and leave the board, its history and its saved files alone.

- **Tool labels**, **Keyboard shortcuts** and **Hover tips** default to on. On smaller windows, the header hides labels and keycaps as space runs out. Hover or focus a tool for its explanation and shortcut. Hiding shortcut hints leaves the keys and the Keybindings reference active.
- **Working units**, **Grid** and **Snap to grid** share the Board readout's settings. Switching units preserves the physical grid pitch.
- **Default fab for new boards** applies to new blank boards. Templates keep their own profiles. Use Manufacturing to change the current board's profile.
- **App icon** changes the macOS Dock icon immediately and on each launch. Choose **Obsidian glyph** to restore the default, or select **Pixel craft** or **Swiss cutout**. The app icon in Finder stays the same.
- **Automatic updates** downloads new versions in the background and defaults to on. See [Updates](releasing.md#updates).
- **Auto-connect to Pan** checks the local connection automatically. **High refresh rate** requests full frame rate on supported displays.

The theme button controls light and dark studio appearance for this session.

## Keybindings

The reference lists the fixed macOS menu accelerators separately from additional studio keys. The desktop app loads `~/.config/pancb/keybindings.json` in place of its default list when the file is valid. The first matching key wins over later entries and the numeric dock shortcuts. **⌘,** remains reserved for Settings. The studio treats Control as Command. The optional `when` property has no effect on dispatch.

The reference is read-only. Actions without a working studio handler and shadowed bindings appear under **Unavailable in this studio**. The default **X**, **Z** and **M** tool modes have no effect in the unified viewport. Route by dragging between pads on the same net. **E** or **⇧E** adds a via during a valid drag before reaching the destination. **Esc** cancels the route.
