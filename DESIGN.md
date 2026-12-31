# Design guidelines

This document describes how Dermes is meant to look and behave. It is distilled from the application as it ships in 1.3.x, and it is the reference for every change that touches the interface: read it before you move a control, add a surface or write a new message. Where it is silent, the existing components are the reference. Where it disagrees with the code, open a pull request and correct whichever of the two is wrong.

The numbered notes in [`docs/`](docs/) record how each version was designed. They are in Chinese and follow the history. This document is shorter and states the rules. The notes in [`docs/development/`](docs/development/README.md) on the demo and the checks are in English.

This document says agent. The code and the older notes call it a `bot`.

## Principles

### 1. The conversation is the product

Dermes is the window in which a person talks to [Hermes Agent](https://github.com/NousResearch/hermes-agent) and watches it work. Everything on the screen serves that.

In practice: Dermes does not grow into an editor or a dashboard. It has no file tree, no terminal, no Git client and no preview pane, and none of them is planned. The [roadmap](ROADMAP.md#not-planned) lists these boundaries and how an item leaves the list.

### 2. Empty at first, revealed by use

A fresh installation shows a title, a centered input box and a single line of hint under it. A connection card appears only when the node cannot be reached.

In practice:

- The sidebar becomes available when there is a conversation to list or a second agent to switch to. Before that, there is no toggle for it.
- The new-conversation button in the title bar appears when a conversation is open and the sidebar is hidden.
- Everything else is reached by intent from the keyboard: `/` for commands, `@` for agents, skills and files, `⌘K` for the palette, `⌘I` for the inspector.
- Help retires itself. The one-line hint under the composer goes away after the first reply.

### 3. No new permanent controls

A new capability finds its place in an existing surface: the palette, the `@` menu, the inspector, the execution trace or settings. It does not add a button to the title bar, a toolbar under the composer or an icon to the sidebar.

In practice: an entry point that is needed only sometimes appears in reaction to the event that makes it relevant. The action to review checkpoints appears under a reply that changed files, and the palette lists it only when there is a checkpoint to review.

### 4. One composer

The application mounts a single text input. It sits in the center of the empty state and at the bottom of a conversation, and it is never unmounted, so a half-written draft and its attachments survive every switch.

In practice: a new editor or form goes into an overlay. The browser suites fail when a second text input appears on the main stage.

### 5. Honest about what the connection can do

What Dermes can do depends on how it reaches Hermes. A Gateway on this Mac or over SSH offers more than an HTTP endpoint, and a remote node without a shell offers less than a local one.

In practice:

- An action that the current connection cannot serve is hidden, or answers with one sentence that says why. It never shows a made-up result.
- A number that is estimated says so next to itself.
- A request that fails is not silently sent another way. An error stays with the transport and the agent it was meant for.
- A summary of the agent's work reports only what its recorded steps show.

### 6. Dangerous actions take two steps

An action that overwrites files, deletes a conversation or changes an agent's configuration first shows what it will affect, then asks for confirmation.

In practice:

- The confirmation stays inside the same overlay and names the consequence. Restoring a checkpoint says that files will be overwritten and that the latest turns may be removed.
- A restore cannot be carried out while the agent is still replying. The sheet says so instead of hiding the reason.
- `Esc` withdraws a confirmation before anything happens.

### 7. Quiet on the machine

Dermes takes nothing from the screen or the network that the user did not ask for.

In practice:

- It contacts the configured node, and GitHub for an update check that the user requested.
- A notification is sent only while the window is in the background, and names the agent, the tool and the duration, never a command or message text.
- An image from the web is not loaded. It appears as a link with its host.

### 8. Keyboard first, and everything clickable

Every action can be reached from the palette or by a shortcut, and every action can be clicked.

In practice: a shortcut is added to the shortcut map in `src/components/ShortcutSheetModal.tsx` and to the tables in all three READMEs in the same change.

## Surfaces

| Surface | Reached by | What it holds |
| --- | --- | --- |
| Title bar | Always | The window buttons, the sidebar toggle and the new-conversation button when they are needed, the node switcher from the second node on, and a pill that opens the diagnosis when the connection fails |
| Sidebar | `⌘B`, or the left edge of the window when it is unpinned | The agents when there are several, the conversations of the current agent, archived conversations, and the gear that opens settings |
| Main stage | Always | The conversation, the find bar (`⌘F`) and the composer |
| Composer | Always | The message, the `@` menu, the `/` commands, attachments, the working directory and the model chip |
| Command palette | `⌘K`, or `/` and Enter in an empty composer | Commands, conversations, full-text search, the model picker (`⌘M`), nodes and preferences |
| Execution trace | Under each reply | Reasoning, tool steps with their input and output, approvals and delegated agents |
| Agent inspector | `⌘I` | The agent's identity and compute, its skills, its memory and its scheduled jobs |
| Settings | `⌘,` | Four pages: General and Chat & Notices under Client, Nodes and Providers & Models under Engine & Models |
| Sheets and dialogs | The command that opens them | Checkpoints (`/rollback`), context (`/ctx`), skills, memory, routines, the roundtable and the shortcut map (`⌘/`) |

## Window and layout

- The window opens at 1020 × 720 and cannot shrink below 680 × 460. The window settings are in `src-tauri/tauri.conf.json`.
- The title bar is transparent and overlays the content, with the window buttons at the top left. The sidebar sits on the system's translucent material, and the stage beside it is nearly opaque.
- The sidebar is one column, about 224 px wide by default and adjustable between 192 and 420 px with the mouse or the arrow keys. With a second agent or a roundtable, a 152 px column for the agents is added on its left.
- Below 960 px wide, the agent column folds into 52 px of icons. Below 760 px, one pane is shown at a time and the title bar gets a back button.
- When the sidebar is unpinned, a 10 px strip along the left edge opens it as a floating drawer on hover.
- The window reopens where it was left, unless that place is no longer on a connected display.

## Color and theme

- Three independent preferences drive the theme, each set as an attribute on the root element: `data-theme` (`system`, `light` or `dark`, with the class `dark` when dark is in effect), `data-surface` (`neutral` or `warm`) and `data-typography` (`sans` or `editorial`). The reading size is `data-font-scale`.
- `/theme` switches presets: `system`, `light`, `dark`, `light-neutral`, `light-warm`, `dark-neutral` and `dark-warm`. `/theme warm` and `/theme neutral` also choose the typeface, and `/theme serif` and `/theme sans` change only the typeface.
- The neutral palette is Tailwind's zinc scale. Use its utilities with `dark:` variants, and do not introduce a second gray.
- Amber marks attention: a blocked conversation, a warning, and the button that confirms a change to files.
- Warm paper is a set of surface colors in `src/index.css`: the stage is `#faf9f5` in light mode and `#191816` in dark mode, and user bubbles are `#efece4` and `#2b2925`. A component joins the preset by marking an element with a `data-*` attribute, such as `data-composer-card`, that the stylesheet can target. A new surface that should follow the preset gets such a hook, and is checked in light and dark mode.

## Typography

- Dermes uses the system font and loads no web font: `-apple-system`, SF Pro Text, PingFang SC, Hiragino Sans GB, then Inter.
- Text around the conversation is small: 11 and 12 px for labels and controls, 20 px for the title of the empty state.
- Reply text is 14.5 px with a line height of 1.72 and is capped at 68 characters per line. Code is 12.5 px.
- The reading sizes in settings scale reply text, code and the composer only: 13, 14.5 and 16 px. Nothing else on the screen moves.
- With the editorial typeface, replies switch to a serif: New York, Iowan Old Style, Songti SC, then Georgia. Interface text stays sans-serif.
- Numbers are formatted for the interface language.

## Controls and overlays

- One overlay at a time. Settings opened from the inspector replace it and offer a way back; they never stack on top of it.
- A dialog is a native `<dialog>` opened with `showModal()`. On open it receives focus itself, not its first button, so that a stray key press cannot confirm anything. The palette is the exception: it focuses its input. On close, focus returns to the control that opened the dialog.
- A click on the dimmed area closes a dialog, except while a save is running or an edit is unsaved.
- `Esc` takes one layer at a time: a confirmation, then the open form, then the overlay, then the find bar, and only then the running reply. A key press that an input method is still composing is ignored.
- A focus ring appears only while the user navigates with the keyboard. `Tab` sets `data-keyboard-nav` on the root element and a pointer press removes it. The ring is 1 px wide and drawn inside the control, in a color per theme. Text inputs show no ring; the caret is enough.
- Shared classes for buttons, fields, segments and notes are in `src/components/settings/styles.ts`. Reuse them instead of writing a new variant.
- Icons are stroke icons from `lucide-react`, 12 to 16 px and matched to the text beside them.

## Motion

- A transition lasts between 120 and 180 ms. A dialog scales from 0.985 and rises 4 px in 130 ms, the sidebar slides 16 px in 150 ms, and the execution trace folds in 180 ms.
- `prefers-reduced-motion` turns all of it off.
- Motion explains a change of state and never delays an action. Repeating animation is reserved for waiting: a spinner, a skeleton, or the dot that marks a step in progress.

## While the agent runs

- Scrolling up stops the view from following the reply. It follows again when the reader comes back within 24 px of the bottom, and is never pulled back by new text before that.
- The finished blocks of a streaming reply stay still. Only the last block is redrawn.
- A steer, an instruction sent while the agent works, is shown beside the part of the reply that it followed. A steer without a reliable position is listed in a summary at the end of the turn.
- While work is in progress, the reply always shows a status: preparing, thinking with its current headline, preparing a tool call, or continuing after one.
- The execution trace has three levels: one line, the list of steps, and the input and output of one step. Collapsed, it mounts none of the heavy content.
- The log of a delegated agent is fetched only while its row is expanded and its work is running.
- The sidebar marks each conversation and agent with one attention level, and the highest one wins: blocked by a waiting decision, running, unread, idle.
- An approval appears in the conversation and can be answered with `Y`, `S` or `N`. A question from the agent appears in the same place. Both keep the order in which the turns raised them.

## Text and languages

- Every piece of interface text comes from `useI18n()`. Simplified Chinese, English and Japanese are written together; the type check refuses a key that is missing in one of them.
- Sentences are short and factual. They say what happened and what to do next, as in "The last turn was interrupted. Check what changed before unlocking." The existing text uses no exclamation marks; keep it that way.
- Write a message as one string with placeholders, not as pieces joined at display time, so that each language can choose its own word order.
- The backend returns an error as a fixed sentence, and `src/lib/strings/backendErrors.ts` holds its translation. A new backend error adds its entry there in the same change.
- Text that is sent to the model as a prompt is not translated.

## Privacy in the interface

- Credentials are write-only. A form accepts a new key and never displays a stored one.
- An attachment whose name looks like a credential file, such as `.env`, `*.pem` or `*.key`, is skipped.
- A file path that comes from model output is checked in Rust before Quick Look or Finder opens it.
- An export leaves out keys and stops when a redaction could not be verified.

## Changing the interface

- Say in the issue which principle a new control or surface follows. A proposal that breaks one of them needs to say why the principle should change.
- Several suites assert the empty first screen: no visible button in the sidebar or the title bar, and exactly one text input on the main stage. A control that appears on the first screen will fail them.
- `focus_browser.py` covers keyboard focus and the return of focus after a dialog, `security_browser.py` the content security policy, and `onboarding_browser.py` the first run. The table in [CONTRIBUTING.md](CONTRIBUTING.md#verify-your-change) maps the other areas to their suites.
- To look at a change without a Hermes installation, `npm run demo` runs the real interface in a browser against a scripted backend. [docs/development/demo.md](docs/development/demo.md) says what it shows and what it leaves out.
- Attach screenshots in light and dark mode, before and after, to the pull request.
- When a change alters what the README screenshots show, regenerate the tour with `showcase_browser.py` and update all three READMEs.
