# Design

Rules for the web interface (`apps/web`). Load this file before changing UI text, controls or layout.

## Design system

### Principles

1. **Progressive disclosure.** No explanatory note appears permanently or on every action. Details live behind a menu, an expander or a details view.
2. **Notes only when they change a decision.** A note that appears every time and carries no new information is removed.
3. **Fixed positions.** Controls keep their place and do not jump with state. A control that is unavailable becomes inactive instead of disappearing.
4. **One term and one format per thing.** One format for model names, one wording per error, one button "Try again" for every retry.
5. **Mobile first.** Input is a single line. Icons with a menu replace long chips. Nothing overlaps while the keyboard is open.
6. **Dense numbers.** Totals first. Individual items only on request.

### Applying them

- Check a new screen at 390 by 844 and at 1440 by 900 in the normal, loading, error and empty state before it ships. Check the canvas at 2560 by 1067 too.
- A loading or error state keeps the current value visible. It never replaces a valid choice with nothing.
- Say what a choice applies to in one short label ("Call", "Text"), not in a paragraph.

### Colour

- The interface is grey without a tint, in light and in dark. Content brings its own colour, so the frame around it stays neutral. All values are roles in `apps/web/client.css`; a component never holds a colour of its own.
- The main action is filled with ink: black in light, white in dark. At most one action per view is filled.
- The accent is one blue and means "look here": focus, links, what runs now and what just changed. It never fills a button.
- Red is for errors and for what ends or deletes, amber for warnings. A state always has a word or an icon beside its colour.
- Window controls are grey. Colour for close, minimise and full screen would only repeat what the icon says.
- Text keeps 4.5:1 on every surface it sits on, in both themes. There are no further themes.

### Model choice

One settings icon (sliders) sits in the same place on every screen: the start page, a conversation and a call. A small mark on it shows what the next input uses: waves for the call, "T" for text. One tap opens one panel.

- The panel has a **Call** section (voice model, thinking) and a **Text** section (text model, thinking). The section that the next input uses is open. The other is one line with its current choice and opens on a tap. A section whose own list failed stays open.
- The Call section has one switch "Working sound", the first row under the divider, so that no "next call" note stands above it. It is the same saved setting as in Settings > Sounds, and a running call follows it at once.
- Below it, the Call section has the switches "Read missed notices" and "Task updates". Both are settings of the voice provider and apply to the next call.
- The scope of a section is one short line: "Applies to the next call", "Applies to the next answer", "Applies to the next message".
- A model is shown by its list label ("GPT-6 Luna"). Its ID appears only while the list cannot name it.
- The panel opens in its final size and place. Loading adds no line and moves nothing: fields keep the current value and dim, and a value that is not known yet shows a placeholder bar (`Skeleton`) in the place of the value. "Loading models…" is read aloud only.
- Failure is one component, `CatalogStatus`: "Couldn’t load the model list. Your current choice stays in effect." with the single button "Try again". The current model and thinking level stay visible. Only a failure changes the height.
- The right end of the input row has one action in one place: a stop square while a text reply runs ("Stop message"), the send arrow when there is content, the call icon ("Start call") when there is none and no call runs.
- Attaching a file switches the mark to "T". There is no sentence that explains it.
- Every file type can be attached. A file that the text model cannot read says "Model can’t read it" under its size, in the input row.
- The call bar keeps its own buttons and does not hold model choices.

### Agent page

- Settings > Agents lists each added agent with one line: its saved model and thinking level, or "Default model". A tap opens its page in the same area.
- An installed agent that is not added yet has one line about what it needs and "Add agent". One that is not installed sits in the closed "More agents" with what is missing and a link to its maker.
- The page has "Model" (with a search) and "Thinking", both on "Agent default", then one quiet line for a trait of the agent that changes the choice. Everything else is under "Advanced".
- The saved choice stays visible while the list loads and when it fails. "Agent default" can always be chosen.
- **Running session:** an agent that OVH does not start. Its page has no model or key. It says in one sentence that a resting session takes a task only at its next input, warns about a session without permission prompts, and has "Create token" (then "Replace token" and "Revoke token") with the plugin steps, which there also install the session hooks and name the command that lets a session take tasks. While a task waits or runs there, "Remove" is inactive and one line under it says why and how to end the task.
- Under the model is "Key": one row per variable with its name and "Set", "Not set" or "Missing", then "Set key" or "Change key" and "Remove key", which is inactive while nothing is stored. A value is never shown again. Removing asks first. One line says when a stored sign-in of the agent wins, and one when a missing key stops its tasks. "Other variable" appears only at the server.

### Tools of an agent

- A failed tool shows the agent's reason in muted text under its name, inside the open task. No further control.

### Tasks for a running session

- A task that waits reads "Waits for your session" with "Since" and the time, not "Queued". An expired wait reads "Not picked up", a lost outcome "Outcome unknown", each with one line on what it means.

### Tasks of other systems

- An open task of another system is a row in Tasks with "End task", also when its line is outside the loaded history. Ending asks first ("Keep task", "End task").
- "Running since … · last answer …" shows only after an hour without a change. OVH never calls such a task failed.

### Call bar

- Keys never change position: Mute, Sound, Interrupt, End. Interrupt is always there and is inactive while nothing plays. Resume audio is the only key that appears for a fault.
- The bar has no status line. The call time sits in the header next to the sidebar button and reads "Connecting…" while the call connects. Without a call, an existing conversation has "New conversation" (a plus) in that place while the sidebar is closed. It does what the sidebar entry does and starts no call. A note appears only when it changes a decision: a warning or a call on another device.
- A muted microphone and sound off show on their keys alone, with no line, so nothing moves. A screen reader hears "Microphone muted" and "Sound off".
- While the system holds the audio back, the microphone key is inactive unless the user muted it, so it never looks live. "Resume" is the way back.
- No price in the call bar. Cost is in Usage.

### Full screen call

- The entry is the button "Full screen call" in the header, next to More. It exists while a call exists and never sits in the call bar.
- A muted microphone and sound off are not written there either; the line keeps its room.
- The page shows the status and the call time at the top, the four keys of the call bar in the same order (Mute, Sound, Interrupt, End) as a large two by two block at the bottom, and "Back to conversation" under them. Resume audio is the only extra key and sits above the four.
- Going in and out is a change of view. It never opens a new connection, and "Back to conversation" never hangs up.
- On a phone in landscape the status is on the left and the keys and the way back are on the right. Ending the call closes the page, and Escape goes back like the button. The page names another device or another conversation when the call is not here.

### Update notice

- A newer release shows on the start page only, never during a call and never over a conversation that is being read.
- It lies over the top of the start page, so that nothing moves. While a phone keyboard is open it gives way to the field.
- It says the version, "What’s new", that the command runs on the computer that runs OVH, the command with "Copy", and a button to dismiss it. There is no button that updates.
- Dismissed, it stays away in this browser until the next version.

### Loaded skills

- **Own row:** loading a skill is one row of its own, never part of a group of tool calls. It covers `skill_load` and a direct read of a listed `SKILL.md` from its start.
- **Look:** grey like a tool call, with the book icon. Green stays with messages from outside.
- **Words:** "Loading skill <name>", "Loaded skill <name>", "Couldn’t load skill <name>", else "Load skill <name>", with the state at the end of the row.
- **Opened:** the short description of the skill, as it was when it was loaded, then the details of the call.

### Questions of an agent

- A question with a selection shows its choices in the card, by their titles: radio buttons for one, checkboxes for several. A written field of the same form sits under them. An optional single choice can be taken back with "Clear choice". One button "Send answer" sends all of them, and it is inactive while nothing is filled in or a required field or a count is missing.
- A count limit is one short line ("Choose up to 2"). The raw form is not shown.
- A question with one field of text, with or without choices, can also be answered in the input row. A form with a field that the screen cannot show says "Answer by voice".

### Code blocks

A fenced or indented block of a text is a card of its own. It looks the same in answers, messages of other sessions, texts beside the conversation, task output and the inbox.

- **Head:** the language as the text names it, else "Code", then "Copy code" and "Enlarge code". The icon turns into a check after copying.
- **Lines:** they never wrap. The block scrolls sideways on its own, so the page never does.
- **Drawings:** one font for letters, frames, arrows and triangles, and lines close enough that frames connect.
- **Enlarged:** the block over the whole screen, scrolling in both directions, with "Copy code" and "Close". Escape and the browser's Back close it and nothing under it.

### Canvas

The page `/canvas` with what waits for the user. It exists while "Canvas preview" is on. A fresh start of the app then opens it; "New conversation" still shows the start page.

- **Drop and paste:** on the overview and the workbench a file that is dragged in or pasted (Cmd or Ctrl and V, outside a text field) becomes a window at once, in the topic and area of the question on the workbench, else of what the user looks at. On the workbench it lies where it was let go. While a file is held over the view one line says "Drop to add to the canvas". A file that could not be added is named with "Try again". It casts no shadow, because nothing waits there.
- **Send to:** a right click or long press on a window opens "Send to" with the names by area, and the card of a file has it as its main key. Choosing a name opens one field for the instruction and "Send". Cmd or Ctrl and Enter sends. Until the recipient has fetched it, the same menu has "Take back from …".
- **Where it went:** a thing that was sent says it in one quiet line at the foot of its window and under the title of the card of a text or a file: "Sent to …", "… picked it up", "Arrived at …", "… is done" or "… couldn’t do it", with what the recipient said. No colour and no badge.

- **One card:** the canvas opens on the next open question, never on an empty area. The order is fixed: the nearest deadline first, then the arrival; a series stays together, and each of its questions counts. The shown card never changes or moves by itself: what arrives changes only numbers, and a new version is announced and asked for.
- **Card:** question, the sender's reason and the answers; beside them its basis: the sender's reply, facts, what an approval covers, and the referenced content itself: a text, a sheet, and a file of the working folder, which shows as picture, PDF or page, else as its name with a download. References stand side by side, and one that needs more room than its share has its own row. Without a basis the card stays narrow and centred; a context of up to 300 characters and up to three short facts (label and value up to 80 characters) are no basis and stand under the question. A fact whose whole value is an ISO date is written as the browser writes dates. A phone shows the basis under the question and keeps the answers at the bottom. A screen of 120rem or wider uses larger type.
- **Place:** on a desktop the card stands a little above the middle while it fits, and hangs from the top when it does not. The place is measured once per card, so typing and opening a panel move nothing. The progress line is as wide as the card, with "N left" at its right end.
- **Tables and facts:** tables on a card have lines between rows only, and a short cell stays in one line. The names of facts share a column as wide as the longest of them.
- **Main button:** only the option that the sender names in `recommended` is filled, and then the reason needs no "Recommended:" (a screen reader hears it at the option). Nothing is read from wording, and an approval has no filled option.
- **Progress:** a thin line with "N left" and "Undo". "Undo" takes the last answer back until its sender has read it, and keeps its room while it is not offered. The counter opens the full list.
- **Places and distances:** on a desktop a quiet switch "Overview", "Card" and "Workbench" stands at the top right and keeps its place and its words; what has nothing to show is inactive. The overview looks from as far as the sidebar says: everything, one area or one topic; of a part that is done it shows everything. All of them are looks at one world, and one ride of 420 ms with the camera leads from one to another, also when it turns back half way. With reduced motion there is no ride. Two fingers on a trackpad ride one step.
- **Windows:** from afar each thing is a window that shows what it holds: a head with its number and topic or title, then the question, what is recommended and below that its basis: the first page of a PDF, a picture, a still web page, a video's first frame, facts, a table or the beginning of a text. Nothing is offered as a button: a window names "Recommended B …", and without a recommendation what there is to choose, as plain text. A long question shows its first sentence large and the rest quieter; with one topic alone it is shown in full. Nothing in a window runs or plays, and a press anywhere on it opens the card.
- **Kinds:** what waits casts a shadow. A text of a conversation with a topic lies quieter, without one and with a grey head: the newest three of a topic, the others behind "+n more" and in the topic alone. A press opens it as a card to read, with nothing to answer.
- **Fields:** from afar areas stand side by side on a surface a step darker than the windows, and fill the stage in columns. The words of each window are measured before it is shown, so it is as tall as they are; with room to spare all are drawn larger, up to 180 percent, and none is stretched empty. Only an area has a heading; each window names its topic in its head. "Topic" and "Area" give their part the whole stage; the rest leaves it.
- **Nothing moves from afar:** a layout is made when a look is taken and kept. What arrives counts at once and gets its window with the next ride; an answered window leaves its place empty. The camera moves only for the user and for what the call talks about.
- **Working from afar:** at the top left "Work through Private, 3", or "Private is done.", for what is framed. A press on a window opens its card; the heading of an area chooses it as its line in the sidebar does. A window is dragged from 6 px on. Let go within its topic it trades places with the one it is dropped on, both move there at once, Escape puts it back and Cmd or Ctrl and Z take the arrangement back; carried to "Workbench" it is added there. The card is out of sight and counts as not shown.
- **Workbench:** one free surface as large as the stage, the same after a reload: the server keeps it. It is there also without a question. Its windows are placed by their share of the stage. At most one question lies there, with a window for the question with its answers and one each for the sender's reply, the facts, the context, an approval and each referenced thing. Anything else from any topic lies beside it. From a card that the user went to, "Workbench" takes that question along; the card that merely stood there, as after a reload, leaves a surface with something on it as it was. On the card and the workbench the question is drawn by the same elements, so a page loads once and typed words stay. An answered question leaves, what was laid beside it stays. The switch shows how many windows lie there.
- **Windows of the workbench:** a head with the number and name, the content and, for a window that a sender placed, a dark frame and "by <sender>" with "Undo" at its foot. The head takes the window up, the lower right corner resizes it, Escape puts it back and a click moves nothing. Against the left or right side the window fills that half, against a corner a quarter, against the top all of it, shown before it is let go. A double click on the head fills all and gives the size back. With the head in focus the arrows move and Shift with the arrows resizes. Its menu offers the halves, "Full surface", "Bring to front", "Take off the workbench", "Tidy up" and "Undo". The × takes a window off the workbench only. A press on a window that lies behind another brings it to the front. The menu of the free surface offers "Bring back …", "Tidy up", "Undo" and "Clear the workbench". Cmd or Ctrl and Z take back the last change. After something was added from the overview, a window filled a part or was taken off, and after "Tidy up" or "Clear the workbench", a line at the top says what happened, with "Undo". The corner to resize shows on hover and focus.
- **To the workbench:** a window of the overview is dragged onto "Workbench". Let go there it is added; held for a moment the workbench opens and it is let go where it should lie, shown while it is carried. Its menu offers "Open" and "Add to workbench". A question with things to look at is laid out with them and takes no single place. A window that lies on the workbench carries a small mark in the overview.
- **Approval on the workbench:** its parts can be taken off like others. While something that it covers is off or lies behind another window, the card does not count as shown, and the first tap on an answer opens the card, which shows everything, and sends nothing. The workbench stays as it is. "Open related question", "Show all questions" and "Only …" leave the workbench too.
- **Empty workbench:** "The workbench is clear." and one line on how to lay something there, which names dropping files.
- **Number:** a card and its row in the full list name the number of the question, "No. 6", as quiet text before the sender, so that it can be said in a call.
- **Following a call:** what the call talks about comes as the card, also when a conversation was in view, and an area or topic that the call stays with narrows the stack. Nothing moves while the user writes or drags, and no focus moves.
- **Overview:** on a desktop, beside the card: "Everything", then one line for each area with its topics, then the topics without an area, each with its number; without a topic "Other". With more than five topics in all, only the areas and one "Other" for everything without an area are listed, and the chosen one shows its topics under it: at most seven, those that wait first, the rest behind "n more". Without any area there is no "Other" and the topics are listed themselves, at most seven. A line makes its questions the stack ("3 left in Private"). At its end: "Private is done." with "Continue with everything else". It never moves to another part by itself. A phone picks the part in the full list.
- **Own words:** a field is always in sight. Without options it is the main answer; with options or fields its text goes along with the answer, and except for an approval it can be sent alone.
- **Long question:** the question is set in three sizes: up to 90 characters, up to 180, and longer. From 160 characters the first sentence stays large and the rest follows as normal text. Above 180 the question column is wider. Nothing is cut off.
- **Quiet keys:** "Later", "Ask back", previous and next. "Ask back" takes the card aside and the next one comes; the reply brings it back. A right click, a long press or Shift and F10 on the head of the card opens a menu with these, "Only …" for its area and topic, and "Show all questions". The content keeps the browser's menu.
- **Full list:** "To decide", one row per question and one per series, with a title and one line: a deadline, the sender, the topic and where it stands. "Asked back", "Later" and "Sent" are folded below. Rows are at least 60 px.
- **Answers:** one tap on an option answers; options are at least 56 px high. The card letters the options A, B, C in the sender's order; the sender's own option ID is not shown. Options, fields and words can stand together, and any of them alone is an answer except for an approval. A question without options is answered in words. The sender's `details` stand in the basis as label and value.
- **Approval:** one tap approves, without a second question and without anything to open or scroll first. A reference that cannot be loaded is a quiet line ("One attachment could not be shown"), never a lock. Everything it covers, unshortened. Only stated parts have a line, the sender's `details` in their order; one quiet line "Not stated: account, recipients" names what is missing of account, recipients and attachments. Above the keys: "Once your answer reaches the agent, there is no way back." Until then "Undo" or "Cancel before it is sent on". No other approval answer can be taken back or changed; other answers offer "Change answer".
- **Nothing left:** "Nothing is waiting for you."
- **Lost connection:** "Not received yet" with "Try again", which sends the same answer once.
- **Sheets:** a sheet to read is a card of the same stack, after the decisions: its text, then its files, the questions it names with their state, and the one filled key "Seen", which takes it away everywhere. A sheet that a question names as its basis is no card of its own. It counts in the overview by its area and topic, and "To read" lists the sheets in the full list.
- **Call bar:** the call bar at the bottom with one more key, "Text", between Interrupt and End. It opens the input row of the conversation; Escape closes it and keeps the draft. Without a call the bar has "Text" and "Call".

## Canvas and macOS conventions

- Apple's Human Interface Guidelines are the reference for the canvas. State every deviation here with its reason.
- Window controls sit top left: Close, Minimize, Full screen. Own icons, no copied traffic lights. Inactive windows show them grey.
- One window is active. Nothing moves focus or enters full screen without a user action, also not voice or agents.
- Automatic placement and tiling never overlap and keep the gap (16 px desktop, 12 px phone). Only a deliberate move overlaps.
- Every drag has a keyboard and menu way. Escape cancels it. Escape never closes a window.
- Never take over browser or system shortcuts. Single keys act only while a window frame has focus and can be switched off.
- Undo names the change and its author and brings the result into view. Only irreversible loss asks first.
- Content size (75 to 300 percent) is separate from window size and stored per item and device class.
- The window number is a name in the title, never a badge. Badges count unread items only.
- Phone: no windows, actions in reach at the bottom, targets of at least 44 px, no gesture as the only way.

### Messages from other sessions

A reply of another session and a notice sent from outside read as messages of someone else, never as the assistant's own answer.

- **Folded:** one line with an icon, "Message from" and the sender, the start of the text on one line and the time. It is folded the same way whether or not the model has passed it on. A tap opens the full text and, for a reply, the server, "View … call" and "Result details". Keyboard and screen reader work as for a tool call, and the line is at least 44 px high.
- **Topic:** the sender's short name for the subject is a small line under the sender and above the message, folded or open. The same line stands above the title of a task (transcript row and Tasks) and of a text or file (its card and its head). A result shows the topic of its task, as does a file that the task returned. The sender's context sentence comes before the text, muted, only in the open message. An inbox row shows the topic above its text, the details show the sentence before the message. A message without them looks as before. OVH never writes either.
- **Open question:** a question that still waits for the user is shown in full and cannot be folded. Once it is answered or gone, it folds like the others. In a conversation that is not selected, a question stays in full, because its state is not known there.
- **Colour:** the accent colour, as a tint with a stripe on the left edge and on the sender. No further colour. Text keeps a contrast of at least 4.5:1 in both themes, and the icon, the words "Message from" and the stripe tell it apart without colour.
- **Outside the fold:** pictures, files and cards of texts stay visible.
- **Sender:** a reply names what the server reports as `sender`, else the server. The name is only a claim, so the opened message always says which server it came from. Nothing is read from free text.
- **Jumps:** a jump from the inbox, "Tasks" or "View … call" opens the target line.

### Files from another agent

- **Message:** a notice with files is one contribution in the conversation: the folded message, then each picture as a thumbnail or the file as a download. A tap enlarges a picture. The inbox details show the same files.

### Artifact

A text the model or the user put on screen to read during the conversation.

- **One at a time.** A conversation shows at most one. The server holds whether it is open, so every device and a reload agree. Closing it applies everywhere.
- **Look:** a text is a document, not a part of the conversation. It has the background of a side area, and its head is set off. Beside the conversation the head carries the document icon of its card.
- **Head:** beside the conversation the title, Undo, Copy, Delete and Close. A long title takes up to two lines before it is cut. On a phone the head is one low row: the title cut to one line, with topic, sender and time in one small line under it, then Copy, the menu "Text options" and Close. The menu opens with the whole title and holds Undo and Delete. Undo takes back one change and is inactive without one.
- **Sender:** a text that another agent wrote says so under its title and on its card, with the time. The model's and the user's own texts carry no name.
- **Change:** the text is replaced at once. The first changed block comes to the middle of the text, a higher one starts at its top. It glows in the accent colour for a moment once it is in sight. With reduced motion it does not fade. A screen reader hears "Text updated", never the text.
- **Unseen change:** a text opens at the last change that was never in sight, on any device. In sight means that the block shows in the text, the page is visible and nothing lies over it. A text never shown opens at its top, and a change that was in sight marks nothing when it is read again.
- **Reading on by hand:** once the user has scrolled the shown text, a change moves nothing. "Show change" floats over the top of the text and leads there; scrolling there does the same. Opening the text again and undo lead to the change by themselves.
- **Step diagram:** an `ovh-steps` block draws in place of its code. One row of keys above the picture, sticking to the top of the text: Previous, "3/7", Next, Replay, Hide or Show text, Enlarge. Next is the primary key. A tap moves at once. Nodes keep their place through all steps and appear when first named; lit ones carry the accent. Numbers mark the arrows of a step with several. Under the picture stand title, text and the numbered arrows; hidden, only a small line with the arrow names stays, from 480 px on the names stand on the arrows, and a screen reader still gets the words. The choice is kept per browser. "Enlarge diagram" fills the screen with the same keys. With reduced motion nothing runs or fades.
- **Asked place:** a passage or step that a sender asks for comes into view and glows, also after reading on by hand. Each screen follows one request once.
- **Delete:** "Delete text" asks "Delete text?" in the same dialog as deleting a conversation, names the title and says that its images stay. In the conversation one quiet line "Text deleted" with the time takes the place of its first card. It has no title or sender and opens nothing. No other text opens.
- **Body:** formatted text that keeps its line breaks and scrolls on its own.
- **Images:** an image of the same conversation fills the width of the text in a box of fixed height, so nothing moves while it loads. The box itself is not drawn. A tap enlarges it, as in the conversation. Every other address stays its description and loads nothing. A file that is gone leaves a quiet note.
- **Pager:** with more than one text in the conversation, a small pill floats over the lower edge of the text, in the middle. It steps to the previous and next one and shows the position ("2/5"), in the order of the list. It takes no row of its own and only the pill takes taps. With one text there is none. The order stays while the text is on screen, so a text that changes meanwhile keeps its place. At an end the button stays in its place and is inactive. Stepping opens a text like any other way.
- **Pill while reading:** reading on hides it; scrolling back and reaching the end bring it back. The text ends with room for it, so the last line reads above it.
- **List:** every text of the conversation is in "Texts and files" under "Texts", the last written first. Its meta line says whether it is shown or unread, names another sender and gives the time. A tap opens it; on a phone the page closes.
- **Phone:** it fills the screen, over header, history, input line and call bar, inside the safe areas. It is no modal drawer. During a call a narrow bar stays at its foot: microphone, call time and End call, with targets of at least 44 px. It names a lost connection, paused audio (with "Resume audio"), sound off and an idle warning (with "Continue"). A waiting question or approval of the conversation shows as one line above the bar, and a tap opens it in Tasks. Its close control is an X, not Back, and the browser's Back closes it. Everything covered is inert and comes back unchanged.
- **Desktop:** it stands on the right, 30 rem wide and at most 45% of the window. An area opened afterwards, such as Tasks or Inbox, lies in front of it until that area closes.
- **Full screen call:** stays free. The text is there on the way back.
- **Card:** in the transcript the call that opened the text is a card with its title. A tap opens it again. Such a card is never folded into a group of tool calls.
- **Unread:** a text that another agent wrote or changed is in the inbox under "Texts" until the user had it on screen or the model had its wording.
- **Focus:** a text the model opens takes no focus.

### File artifact

A PDF, HTML, audio or video file of the conversation is an artifact too: one per file, stored closed. It never opens by itself.

- **Head:** the title, "Download file", "Delete file" and "Close file". On a phone "Delete file" is in the menu "File options". A file is never edited, so Undo and Copy are not there. The title is the file name unless the sender gave one.
- **Pager:** the same pill. Once a file is among the artifacts, a screen reader hears "Item 2 of 5" and the buttons are "Previous item" and "Next item". A PDF hides and returns it like a text. A page reports no scrolling to the app, so over it the pill turns faint after two seconds and is strong again when touched.
- **PDF:** pages under each other, fit to the width of the sheet. One button in the corner switches between "Zoom in" (200%) and "Fit width". Links, forms, search and text selection are left to the download.
- **Audio and video:** the browser's own player in the middle of the sheet, a video inside the page and as large as the sheet allows. Nothing starts by itself, and only one file plays. While this browser is in a call, also while it connects again, the player is dimmed and takes no input, with the line "You can play this after the call." A call that starts stops what plays, and nothing resumes by itself. A file the browser cannot play says "This browser can’t play the file." with "Download". Turning the phone keeps the sheet, like an HTML page.
- **HTML:** the page, in a frame of its own that may use the whole sheet. It starts as soon as the sheet opens, also when the model or another device opens it. The one exception: a page that was already open when the app loaded waits behind the single button "Show page", so that a page that never ends cannot freeze the app after every reload. That is the open file of the first conversation read after the load, also when the app starts on the start page, as an installed app does. Turning the phone keeps the page as it is: the sheet stays over the conversation, also in a wide window, until Close. The file is downloaded with the key in the head.
- **List:** one row per file under "Files", not under "Texts", with the same meta line as a text. A tap on the name or on the file in a message opens the sheet.
- **Delete:** "Delete file" asks "Delete file?" and says that the file also leaves the messages it came with. There the chip reads "File deleted"; a card becomes the line "File deleted".
- **Unread:** a file that another agent showed counts as read only once its content was on screen (for an HTML file, once its page has loaded) or the model had read its whole text. The summary alone is never a read.

### Side areas

Inbox, Tasks, Texts and files, Usage and Settings are one component. Only the content differs.

- **Head:** Back (on a phone) or Close, the title, and at most one main action such as "Mark all as read".
- **List:** one row format: a title and exactly one meta line. Everything else is in the details.
- **Details:** the detail view opens in the same area, not in a new one. A text in the inbox has none: a tap opens it in its conversation, and its read control sits on the entry.
- **Placement:** on a phone an area is a full page with Back. On a desktop it is a panel beside the conversation. The conversation itself carries no file list.
- **Back:** what covers the view (drawer, side area as a page, full screen call, image view, dialog, artifact on a phone) is a layer. The browser's Back closes the top layer and changes nothing else. A layer closed by its own control leaves no history step. Menus take no step and close along. New layers call `useLayer`.
- **Entry:** on a phone through "More" in the header, on a desktop through its own icons in the header. Settings is always at the bottom left of the sidebar. The theme (same as device, light, dark) lives in Settings under Device, not in the header.
- **Numbers:** only unread inbox items get a number, on a phone shown on "More". Tasks show "n running" in the menu.
