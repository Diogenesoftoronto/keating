# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 4.3.4

### Learn from code and papers

- Open one of nine projects at [Codebases](https://keating.help/code), bring your own public repository, or choose a paper at [Papers](https://keating.help/papers). See the [4.3.0 notes](#430) for the courses, games, companion and terminal changes.
- Codebase pages in the terminal now wrap correctly when a symbol expands to several ASCII characters.
- Linux desktop packaging waits for every linked file before archiving. The release now checks RPM signing on Ubuntu 24.04 before downloading the installers.

## 4.3.3

### Study code, read papers and practise

- Start at [Codebases](https://keating.help/code) or [Papers](https://keating.help/papers). See the [4.3.0 notes](#430) for the courses, games, companion and terminal changes.
- In the code reader, pressing Enter on a line and then opening a definition keeps keyboard focus in the dialog. Escape takes you back to the control you used.
- The desktop reader loads the code film tools on demand. Its Linux packages include the upstream notices for those tools and their dependencies.

## 4.3.2

### Learn a repository or paper

- Open a public repository at [Codebases](https://keating.help/code) or choose a paper at [Papers](https://keating.help/papers). The [4.3.0 notes](#430) describe the new courses, games, terminal and companion.
- Tests for importing progress and selecting practice questions now keep their storage separate. The paper walkthrough checks that reading progress has been saved before reopening it.

## 4.3.1

### Codebase lessons and offline tutors

- Learn a repository from its source, review changes and practise with quizzes in the browser or terminal. The [4.3.0 notes](#430) cover the new courses, papers, games and companion.
- The release checks now run offline Pi sessions without inherited Node build flags. Linux desktop packaging includes the Vulkan loader needed to test the offline tutor.

## 4.3.0

### Learn a codebase

- Paste the address of a public repository on GitHub, Tangled or Radicle at `/code`. Your browser reads it and makes a map you can walk into, a course, questions, films and a review of any change. You need no account and no model for that. Nine repositories are ready to open.
- Courses teach a project from its own code: follow a call, put a function back in order, find the changed line, run a function in the browser. When its history has been read, two more units ask why it exists and where it is going. Only a checkpoint passed without help shows a unit, and it is asked about again at least twelve hours later.
- The overview tells who makes a project, why, how it got here and where it is going, in the words people left in its commits, issues, pull requests and releases.
- Ask why a file or some lines are there. Keating quotes whoever wrote the reason down, follows a file to its earlier names, and says so when nobody did.
- Review a pull request, a patch or a commit in steps: first the problem it answers, then what changed and who depends on it, then questions about it.
- Type a question into Find in this code to get the places that answer it. The tutor beside the code cites lines for what it says, and a wrong citation is marked.
- `keating codebase` does the same in the terminal, for a folder of yours too: `index`, `tour`, `quiz`, `course`, `story`, `search`, `diff` and `why`.

### Read a paper

- Open a paper by its link, DOI or arXiv number, or choose a PDF, at `/papers`. Its text is set in one column, with the sections, figures and sources at hand.
- Guess what the authors found before you read it, say a passage in your own words, and answer questions that the paper's own words settle. The tutor cites the page behind what it says.
- Papers in Chinese and Japanese are read the same way, with their sections, tables and figures.
- An open index of 29 papers that anyone may share, grouped by the question they help to answer. An AI model wrote its descriptions and questions, no person has gone through them yet, and the page says so.

### Courses, games and review

- `/learn` drafts a course toward a goal of yours, from a topic, a text or a repository. You agree to the plan first. Questions show the passage or the lines that settle them.
- Three new games are made from a chat, a deck or a repository: put steps in order in Trace, strike wrong lines in Misprint, put missing words back in Bookmoth. What you miss can become flashcards.
- Recess has painted scenery and recorded sounds, asks its questions with time to read, can be paused, and flies the robot you dressed.
- A workshop for the robot: earn parts by checked study, try them on, name him and save outfits.
- Keating has sounds of its own for answers, cards, chat and games. Settings → Interface → Sound turns them down, one kind at a time, or off.
- Flashcards show formulas and code, and keep their schedule when a deck is rewritten.
- Cards from Anki come in as Anki shows them: each side of a reversed card, one gap at a time, in their own decks and on the right day. Suspended cards come along as paused and are never due. Decks that you imported before stay as they are.
- A missed answer in another language is marked word by word before it is given away.
- A quiz can be handed in with questions skipped. It was refused every time before.

### Films about code

- The tutor can make a short narrated film about code, in a chat or beside a repository. The lines on screen always come from the code.
- `keating explain` turns a film into a page that plays from disk, with captions, and into an MP4.

### The terminal app

- `keating tui` is rebuilt as one page in the colors of your terminal. It opens on what there is to do: sessions, cards that are due, courses and questions to start from.
- It asks every kind of question a quiz can hold, one at a time, and keeps your answers when you leave. Formulas are drawn instead of printed as TeX.
- Press Ctrl+G to learn the project you are in. You get its parts drawn in cells, its story, a course with checkpoints, practice, and any change explained step by step. When you ask something there, the tutor gets the lines you are looking at.
- The tutor in the terminal can make plans, ask and grade quizzes, and save your goals and notes. Pi held Keating's own tools back until now, so it could only talk about them.
- What you did last is saved when you close the terminal in the middle of a session.
- Your name stays in the side panel, and the portrait beside it is gone. So are the portrait options of `keating profile`.

### What Keating remembers

- Only what you wrote yourself counts as yours. Quoted passages, attached files and the tutor's words are no longer taken for something you said or felt.
- Where nothing was measured, a score says unknown instead of zero.
- One rule marks an answer everywhere, and the quiz score you see is the one that is recorded.
- Deleting a chat also deletes the memories, passages and saved judgements that came from it, on the web and on the phone.
- Learner files that cannot be read are kept, instead of being replaced by an empty one.
- What earlier versions left of chats you deleted is cleared from your device once. A deleted chat also takes its second replies and the lessons in it along.
- In the Rust desktop app, deleting a chat now removes its hidden replies and saved activities from future exports. Study plans, assignments and learning records stay.
- When a chat cannot be saved, it says so under the message box until a save works again.
- A message you send while the chat is still opening arrives. It used to vanish.
- If you stop a web reply while Keating is writing an activity, reopening the lesson leaves it stopped. You can still retry the reply yourself.
- Keating keeps answering when your device has no room left to save the chat, and says that it is not being saved.
- Answers in a lesson are still there after you reload the page. Until now, those given in the visit in which Keating wrote the lesson looked unanswered the next time. They come back.
- Lessons take much less of the browser's room, and older ones make way before it is full. After some 390 lessons, new answers used to be refused.
- An export from an early version of Keating comes in again. Its sandbox code history cannot be read any more and is left out; your chats and records are not.
- A repository you studied stays listed at `/code` when its code is not on this device, such as after an import, and you can have what you did there forgotten.
- An export holds your progress in papers, codebases and courses, the answers inside your lessons, and your robot with what it earned and wears. An import brings in the whole file or nothing.
- You can delete a flashcard deck, and forget what you did with a paper or a repository, not only its files.
- You can remove a goal you made with the tutor, in Settings → Learning → Your profile, under What Keating is told, and on the Learn page of the phone app. Until now it came up in every new chat for good.
- Two tabs on one paper no longer undo each other's notes and answers.
- Cards you rate inside a lesson in the terminal come back in its review.
- Messages with files from older web chats can be read in the terminal after a sync.
- `keating improve` bases its proposals on what was measured, and prompt revisions are compared by one rule that the report explains.

### Privacy and safety

- `keating web` can be reached from this computer only. `--listen=0.0.0.0` opens it to your network, as it was before. It never hands out `.env` files, private keys and other files that hold secrets by custom.
- A chat that you bring in from a file, or from a training file, goes on with the model you have under that name. A file made by somebody else could name an address of its own before, and your key for the provider would have gone there.
- Usage analytics no longer say which repository, paper, course or public profile somebody opened.
- The desktop app keeps long lessons. It used to refuse a lesson above 64 kB without a word.
- The desktop app opens on Linux computers without the system library `libatomic`, such as Fedora's Atomic Desktops. It used to end before it had a window, without a word. The AppImage brings the library now, and the deb and the rpm ask for it. If the app still cannot start, it says why.
- The settings of the desktop app say whether your sign-ins and keys are encrypted, or are gone when you quit because the computer has no keyring. They could not find out before.

### Around the app

- A chat about a repository or a paper says so in your list of chats, and opens beside it.
- Such a chat still opens beside its repository when it comes back from a file you exported.
- The desktop app finds your goals, cards, profile and settings again each time you open it. They were kept for an address that changed with every start.
- The desktop app opens for people without a course account, and at once when there is no network. It gave up after fifteen seconds before, or showed nothing for almost half a minute.
- A sign-in of the desktop app also works in a browser that sends many cookies or privacy signals along. It ended on an empty page before.
- When a model provider asks for fewer requests, Keating waits and tries again, whichever words the provider uses. Some of these errors used to end the reply, or to say that the conversation was too long.
- Decks that you export for Anki open in Anki again. Current versions refused the file. Line breaks, code and signs such as < come through, and a card is due there on the same day as here.
- The landing page opens a repository or a paper from its address, and lets you look around Flask before you do.
- New guides for codebases, papers, films, games, the workshop, sounds and the terminal at docs.keating.help, and new pages for developers at dev.keating.help.
- New desktop apps are being built in `desktop/rust` and `desktop/blood`. Neither is released.
- The Rust app can open a repository, trace dependencies on its map, play a walkthrough and check what you remember. It also opens saved courses, tracks lesson drafts and offers three games using your study material.
- Keating now reads local Git history and workspace diffs without running commands configured by the repository.

## 4.2.28

- As you type a question, three small icons show whether it has a clear focus, enough context, and a goal, with a short nudge for what's missing. Tap an icon for a one-line tip. It runs on your device and never blocks sending.
- The Live button in the mobile composer is now icon-only.

## 4.2.27

- Mercury 2 works in the CLI and the mobile app, with your own Inception key or through `keating login --model=mercury-2`.
- Signed-in mobile learners can run, cancel and rate learning jobs from the account screen.
- Teaching reports have shareable /s/reports links and an offline PDF.
- Tables in chat scroll in their own labelled region, with clearer cells.

## 4.2.26

- Try Keating straight from the landing page. Pick a topic, a sentence that lost you, or a hunch, and Keating asks you a first question right there. Carry on into a full lesson when you're ready.
- Sketch how a cup of coffee cools, then compare your guess with a cooling model.

## 4.2.25

- Replies to Keating's questions now come fast unless you are answering something. A quick check decides whether a reply needs a full review first.
- Follow-up research can search the web again.
- Quote parts of a tutor reply and add a comment to each quote, up to five per message. Tap a sent quote to jump to the passage.

## 4.2.24

- A follow-up to an earlier reply no longer answers your newest question a second time. If you have moved on, it says which reply it is following up, and a suggested activity for a topic you have left is dropped.
- Fewer follow-ups: Keating no longer sends a second message just to offer an activity when its reply already asked you something, and it skips corrections that are only technicalities.

## 4.2.23

- Replies start straight away. Keating answers first and checks in the background; if the check finds a mistake, missing help or a useful activity, a short follow-up arrives a moment later. Graded work, open activities and answers to Keating's questions are still reviewed before they appear. To review every reply first, turn on "Review every reply before it appears" in Settings → Learning.
- Recess questions about a diagram or photo now show that picture beside the question, and a question that needs a picture it can't show is skipped. Pictures load before takeoff, and picture questions give you more time to read.
- Attached PDFs show as a small preview of the first page with the file name and page count, in chat and on shared pages, instead of their extracted text.
- A lesson plan no longer repeats its title above the plan card.

## 4.2.22

- Keating no longer withholds replies. When its reviewer can't approve a draft, you get the best draft marked "Not fully verified" instead of an apology. If review can't run at all, for example on an image or a very long conversation, the tutor still answers, with the same warning.
- When the reply model fails before writing anything, you see a clear error with a retry button. "Try again" now retries that turn in place instead of sending your message a second time.
- Drafts that cite sources are no longer rejected for lack of evidence the reviewer was never shown.
- Shared conversations are easier to read: your quiz answers show as answers instead of raw data, failed turns are a single line, and turn numbers count up in order.
- Keating's account models now match exactly what your account can use, and model choices keep up with new releases from each provider.

## 4.2.21

- New hands-on replies for heavy-learning fields: a 3D heart and chest you can turn, pull apart, label and slice like CT; a pharmacology lab for dosing, loading doses, receptor antagonism and chemotherapy cycles; a research-methods lab for causal diagrams, diagnostic tests, survival curves and forest plots; and a physics lab for electric fields, interference and quantum wells.
- Every clinical and scientific claim was checked against sources by two independent reviewers. Clinical models are labelled educational and are never offered for a real patient's care.

## 4.2.20

- Staging deploys build again: the media manifest and download script now upload with the staging snapshot.

## 4.2.19

- Tutor replies can now include a hands-on activity where you drag the subject itself: build a state machine, construct with a compass, compare fractions on a number line, solve an equation by moving its terms, compose permutations, explore a linked simulation, sort and label, regroup a dataset, rework a study plan, or link a passage's sentences to its claims.
- Share with Keating sends what you did back to your tutor, so the next reply responds to your actual result.

## 4.2.18

- After Keating grades your answer, its explanation of the grade is no longer withheld as if it were doing assessed work for you.

## 4.2.17

- Grading an answer you submitted (by card or typed in chat) no longer fails with "Couldn't produce a reply" when the reviewer is unsure whether explaining your saved answer counts as doing the work for you.

## 4.2.16

- Fixed being signed out of Not Organic a few minutes after signing in. Signing in could create two device keys at once, so the first session renewal was rejected.

## 4.2.15

- A typed answer still reaches the open question card after you asked for a moment to think, so it is graded instead of being treated as a separate message.

## 4.2.14

- Typing your answer in the chat now counts as answering the open question card. Keating checks that the message is an answer, submits it through the card and saves a grade, just as if you had pressed Finish check. The card shows "Answered in chat" and your message links back to it. Messages like "let me think" or "hint please" stay ordinary chat.
- After Keating gives feedback on its own, a "Next question" button lets you continue the quiz in one tap.

## 4.2.13

- Switching chats and opening the model picker are faster. The outgoing chat no longer re-renders before the new one appears, the picker loads its rows as you scroll instead of all at once, and several page-wide style recalculations are gone.
- When Keating can't verify a reply to your answer because it also asks the next question, it now sends checked feedback on your answer instead of "Couldn't produce a reply". If even that can't be checked, you get the best available feedback marked as not fully verified.

## 4.2.12

- A short reply to the tutor's question, such as a single letter, is now always reviewed as an answer instead of being treated as a simple message.

## 4.2.11

- Hosted Jev is recognized again when it reports its router-qualified model name, so feedback, prediction and saved-grade turns get their focused explanation candidate. Graded answers in the web classroom are explained instead of withheld.

## 4.2.10

- Fixed a 4.2.8 regression: after Keating graded a submitted answer, the follow-up explanation could be withheld because the turn reused its pre-grade plan. Keating now plans again once an answer is graded.

## 4.2.9

- The place-value model fits on a 375px phone screen: each column's count sits above its add and take-away buttons, which stay full-size touch targets.

## 4.2.8

- Tool-using turns plan once. When the tutor searches or uses a tool, the next round reuses the turn's plan instead of asking Jev to plan again, and still reviews the new reply against what the tool returned.
- Drafted turns start sooner. Jev's quick "is this simple?" check now runs alongside planning instead of before it; a simple turn cancels the plan and answers directly.
- Jev can now suggest the early-learning models (number line, ten frame, place value, fraction bars, counting arrays, clock) when a young learner or early number, fraction or time topic would benefit from seeing the quantities.

## 4.2.7

- Recess has new bosses and minibosses, each with its own scene, attack patterns and tells, plus rival encounters, bombs, trick shots and gentler aim assist. Two-finger touch gestures work during flight.
- On phones the thinking level lives in the top bar's model picker instead of the composer, and the composer and bottom tab bar are tidier. Voice mode works again on phones.
- The chat header names a thinking level only when you chose to set it yourself; otherwise Jev picks it per turn.

## 4.2.6

- Simple messages get a direct reply. Before drafting, Jev makes one small check: does this turn need a planned and reviewed reply, and how much thinking does it need? A greeting, a thanks or a short familiar fact now streams straight from the tutor at the chosen thinking level. Grading, open activities, practice and anything Jev is unsure about still go through the full review. Settings' review panel labels these turns "answered directly".
- Drafted turns use fewer hidden rounds. An ordinary turn releases its first passing draft and compares two openings only when an activity is worth weighing against prose. Feedback, prediction and grading turns compare one targeted and one general reply instead of four. Ordinary repairs stop after three attempts. On a clean drafted turn this halves the judge requests and tutor drafts. Research runs keep the wider comparison.
- Jev chooses the thinking level. The Reasoning control is hidden by default on web and mobile, and the tutor may think up to high when a turn needs it. Turn on "Choose the thinking level myself" in Settings → Teaching to bring the control back as a ceiling.
- Six early-learning components for younger learners: NumberLine (with hops for adding and subtracting), TenFrame, PlaceValue (hundreds, tens and ones), FractionBars, CountingArray and Clock. The tutor can show one as a picture, or ask the learner to work it and press Share my answer. They work with touch, mouse and keyboard, and in the terminal and mobile apps as text.

## 4.2.5

- Compare three production classroom sessions that used the same implicit prediction prompt and MiniMax M3.1 Flash. The inspector includes each original turn, the Jev grading round and its withheld follow-up. [Inspect the three sessions](https://chat.keating.help/chat?settings=diagnostics&source=hosted-guidance)
- After a grade is saved, the classroom now tells the learner when the tutor could not finish the explanation. The original Question displays the grade.
- If an unguided tutor request ends early, Settings, the CLI and WebMCP can find that turn by its requested tutor. The export records a returned model name when the provider supplies one.

## 4.2.4

- Settings includes the original production recording of a learner asking to guess a sock colour. Inspect which of four drafts Jev chose, when the Question appeared and how the two pair reviews overlapped. [Open the recorded turn](https://keating.help/reports/teaching-interfaces/diagnostics.html?source=hosted-sock&view=pair-reviews)
- A new classroom Question opens with its prompt and first choice in view. Learners who scroll back while the tutor writes keep their reading position and keyboard focus.
- When a saved comprehension question has a stem, Jev checks what the tutor is grading. The review distinguishes a factual prediction from a personal preference, including when the form has no answer key. A paired test across 15 primary examples improved from 14 to 15 correct decisions. One additional mixed question still triggered a false alarm.
- When Jev asks to grade a saved answer first, one draft in each pair can use only the grading tool for that answer. The other drafts retain their usual teaching tools. Settings and machine-readable diagnostics show which drafts had that scope, the findings on each draft and its release eligibility. [Inspect the submitted answer](https://keating.help/reports/teaching-interfaces/diagnostics.html?source=hosted-submission&view=pair-reviews)
- A tool-only grade for an already submitted answer keeps Jev’s original scores. Keating marks the check about continuing past an unanswered Question as inapplicable when the qualifying draft has no visible text. The browser applies the chosen grade to the exact saved answer in a single storage transaction.
- When grading triggers another tutor round, the inspector, CLI and WebMCP keep both rounds under the same learner turn.
- The web classroom shows the saved verdict beside the submitted answer, including when the tutor’s explanation is withheld. After a successful grade, two of Jev’s four candidates are asked to explain that verdict briefly.
- On mobile, Jev-guided tutors can grade a factual choice even when the Question has no answer key. The app ties the grade to the saved submission and records the result together with its tool receipt.
- Web Settings lets a learner select Google Gemini Decision 1 for teaching decisions and use their own Google API key alongside their chosen tutor.
- Turning decision reviews off in the web classroom sends the learner’s turn directly to the tutor. Previously it could stop at planning before the tutor received the message.

## 4.2.3

- Fixed a hosted classroom failure that stopped Jev from planning a reply when Railway handled HTTPS. Staging now checks that a browser-origin request reaches the relay’s API key check before promoting a clean build.
- The hosted Jev relay preserves nested decision state as JSON. The training-dataset upload route recognizes the same public HTTPS origin before checking consent and sign-in.
- Settings, CLI and WebMCP recordings identify planning failures before the tutor writes a draft. New records preserve the configured reviewer and failure reason. [Production incident and field guide](https://keating.help/reports/teaching-interfaces/jev-pairs/index.html#production-relay)
- The classroom keeps its turn observers attached across screen updates. A failed first turn in a new conversation now survives reload and can be inspected from Settings or WebMCP.
- A late read of saved provider keys can no longer erase a key someone has just typed in Settings.

## 4.2.2

- On each Jev-guided classroom turn, the tutor writes four private replies. Jev checks each reply and compares drafts 1–2 and 3–4 concurrently. Keating publishes one eligible answer and executes only its tools.
- A learner answering an open Question can receive feedback in chat. A learner who wants to guess before hearing the explanation can get a Question field. In each case, one draft per pair focuses on that action while the others retain the usual teaching tools.
- Settings, the CLI and WebMCP now expose which drafts Jev preferred, which passed their individual checks and which reached the final comparison. Each recorded pair has timing information. [Inspect the classroom recordings](https://keating.help/reports/teaching-interfaces/diagnostics.html?source=jev-pairs&view=pair-reviews)
- MiniMax M3.1 Flash is selectable as a tutor. If every draft request reaches the provider’s rate limit, the learner sees a rate-limit notice and the inspector retains the requested tutor. [Two matched prediction prompts](https://keating.help/reports/teaching-interfaces/jev-pairs/index.html#later)

## 4.2.1

- When a learner wants to try a prediction, Keating can keep a working Question from an eligible tutor draft. A learner who answers the open Question in chat can receive feedback on that attempt.
- In Chat → Settings → Diagnostics → Interface use, inspect which controls the tutor wrote, which reached the learner, and how many turns elapsed after a cue. The CLI and WebMCP expose the same records. Diagnostics also show when a reply included a checkpoint after the learner declined a quiz.
- The [interactive study](https://keating.help/reports/teaching-interfaces/final-review/index.html) compares Jev, Gemini Decision and unguided tutors on synthetic requests. It includes the two recovered prediction fields and a classroom case where the reviewer still withheld correct feedback.

## 4.2.0

### Sources for factual claims
- After a reply is shown, Keating checks up to three of its factual claims. Common knowledge such as "Paris is the capital of France" and claims the reply's own sources already support are skipped. Each remaining claim gets a web search.
- Pages that support a claim appear under the reply as sources. If a claim can't be sourced, the reply gets the small unverified icon, and its tooltip names the claim.
- If extraction, web search or the judgement model is unavailable, the reply shows normally with no warning.

### Replies that kept regenerating
- An interactive component that failed to build asked for a rebuild again on every page load. Each request copied the whole broken component into the conversation, which could make the rebuild itself fail, so it repeated. Keating now asks once per component and sends only the error.

### When Keating can't reply
- A reply that couldn't be produced now offers "Try again" and "Reload Keating". Neither runs unless you click it.

### Sign-in
- Signing in with Not Organic now also turns on learning extraction along with web search. Both can be turned off in Settings, and anyone who already turned extraction off keeps it off.

### Verification
- The root (1,148 tests) and web (3,795) suites and the typechecks pass. The new screens were checked in Storybook in light and dark mode.

## 4.1.1

### Chat
- When Keating can't produce a reply, the chat now shows a short "Couldn't produce a reply" label instead of a red box with failure codes and draft counts. Hover over or focus the label to see the reason in plain language. Messages saved earlier display the same way.

### Verification
- The web typecheck and the review-notice, draft-status, draft-gate and shared-session tests pass. Checked in the browser that the label shows its reason on hover.

## 4.1.0

### Interactive tutoring pages
- The tutor can write an interactive page that appears in the chat. It runs in a locked-down frame with no network access. Learners can view its code, and anything they share from it comes back to the tutor as their next message.
- Full-screen pages keep keyboard focus inside while open and return it when closed.

### Public profiles
- Learners can write and preview a public profile: what they are learning, shared work, tutor feedback (labelled as AI), next steps and links, with a choice of accent colour, layout and section order.
- Profiles publish to the learner's own AT Protocol account and are shown at `/u/<identity>`. Visitors can report a profile, and operators can hide one from the site.

### Self-paced courses
- At `/learn`, Keating drafts a short course plan from a paper you name. After you approve it, each step is prepared in the background up to a spending limit, while a Keating tab is open.
- Reading, answering with help, answering alone, recalling later and applying to a new case are counted separately.
- Progress bar, numbered steps, a "Next" button after each activity, saved half-written answers, and Ctrl+Enter to submit.

### Review, usage and benchmark
- The review page shows overall progress and a "review next" button, with filters and sorting.
- Usage has a period control with change against the previous period, spend by model, and Keating credit balance with recent charges.
- The benchmark ranks a model only once it has enough evidence, shows a likely range for each score and marks ties.

### Chat and accounts
- Chat records sync across devices for signed-in accounts. Sign-in now also requests the sync permissions.
- Study room fixes: removed members lose their live connection immediately, mobile chats keep their owner, and undoing a turn judgement no longer races with new replies.
- Replies the tutor could not verify show a subtle icon with a tooltip instead of a boxed card.

### Accessibility and design
- Dark mode on profile pages now has its themed background; pale text previously sat on white.
- The shared focus outline is now clearly visible.
- Keating's own "Reduce motion" setting is honoured by scrolling, confetti and other animations.
- Courses and profiles use the app's shared colours, corners, buttons and page header.

### Teaching benchmark
- Keating Teaching Check is re-sealed as version 1.1.0 against the current tutor prompt (now 18 tools), the current lockfile and Bun 1.4.4. The original 1.0 freeze is kept unchanged in `versions/1.0.0`, and published results remain tied to it.
- Fixed the system-prompt export and the boot-file bundle, which had fallen out of date with the source.

### Verification
- Local verification: web, root and contracts suites and the typechecks pass. Mobile keeps its known native-core baseline failure, which is caused by the local linker setup.

## 4.0.20

### Reliability
- Shared sessions, courses and submission attachments are stored on the server's persistent volume and survive deployments. Storage locations configured by environment variable were previously ignored at runtime, so these were lost whenever the server was redeployed.

### Verification
- Local verification passed all nine typechecks and the root, web and contracts suites. A restart test confirmed a share created before a server restart is still served after it.

## 4.0.19

### Shared sessions
- Share pages show interactive components as summary cards instead of raw component source, and best-effort replies no longer show their internal review marker.
- The shared transcript sits directly under the page header instead of inside a second card that repeated the title, read-only badge, date and counts.

### Previews
- Response previews in the review workspace, comparisons and shares summarize every component kind: coding challenges, music labs and language practice no longer disappear, and diagram, audio-response and video-response tasks are labelled as such.

### Verification
- Local verification passed all nine typechecks and the root, web, contracts and Flue suites. Mobile retains the known native-core baseline failure and one pre-existing activity-learning test failure, unchanged since 4.0.17.

## 4.0.18

### Sharing and sign-in
- Fix shared session links (`/s/:id`) rendering a blank page in production: the page shell is now bundled with the server instead of being read relative to its working directory, and a missing shell returns an error instead of an empty page.
- Fix hosted chat requests failing CORS preflights: session-affinity headers the account gateway does not accept are no longer sent, while prompt caching keeps its session key in the request body.
- Not Organic sign-in returns to where it began instead of reopening the chat that last failed; Flint preview models are available with their own inference scope.
- Leaving a chat for review, share or course pages releases its lock, so returning no longer reports "This chat is open in another tab".

### Study rooms
- Study rooms: shared, facilitated rooms with invite links and QR codes, teacher review of tutor replies, private follow-ups, and running summaries of long rooms.
- The tutor can list a learner's rooms or open one and create an invite link from an ordinary chat, only after the learner agrees; the learner sends the link themselves.

### Grounded replies and references
- Learning extraction now also captures the learner's own ideas, the tutor's worked examples and assigned tasks.
- The tutor cites passages from earlier in the conversation as references. Hovering one shows the original words; selecting it scrolls to that message and highlights them. A reference that can no longer be found is shown as plain text.
- Draft checks now see the web search results the tutor received and the passages it was offered, so replies that cite them are verified against the actual sources.
- Draft receipts name any tool a draft tried to call that the session does not offer.

### Learning outlook
- Coming up shows an outlook from the learner's own saved answers and card ratings: the likely range of their next graded answer and next recall rating, labelled as unvalidated, plus the saved questions they have missed most often with a "Practice this" shortcut.
- When a learner mentions a deadline, a "Plan around" chip on their message offers to add it to the goal or study plan; nothing changes unless they choose it.
- The tutor is offered the learner's most-missed saved questions as optional retrieval practice.

### Teaching components
- Add `PersonBrief`, for preparing to meet or study someone (a sourced profile, questions to ask and a debrief), and `Connect`, for taking an idea to other people online or offline and reporting back.
- Drafting progress shows plan, write, check and choose stages, with per-turn judgement summaries in the review workspace.

### Fixes
- Web search results keep their titles and snippets, and display domains correctly (international domains, parentheses in URLs, trailing dots, ports).
- Interactive components still arriving are no longer treated as broken, which had triggered spurious "Interaction failed to build" repairs; the draft checker rejects component blocks the chat could never close.

### Verification
- Local verification passed all nine typechecks and the root, web, contracts and Flue suites. Mobile retains the known native-core baseline failure and one pre-existing activity-learning test failure, unchanged from the deployed build.

## 4.0.17

### Operations and configuration
- Add documented, guarded worktree, verification, release, staging, promotion, status and mutation commands with matching Devenv tasks.
- Centralize public model roles, service URLs, Not Organic scopes and cost limits in `packages/runtime-config`, with a guardrail against scattered model IDs.

### Reliability and accessibility
- Preserve queued learner answers with their originating session across navigation, and prevent mobile data clearing from restoring drafts.
- Fix ordering-question validation, literal replacement text, TUI sidebar refresh, release-note insertion and lockfile version consistency.
- Improve accessible settings, language entry, profile clearing, pricing retries and onboarding recovery.
- Preserve mobile lesson and diagram drafts, prevent late dictation from restoring sent text, and keep chat from scrolling while the reader reviews earlier messages.

### Maintainability and verification
- Extract large agent, TUI, mobile, course and teaching functions; share diagram editing, question serialization, string distance and draft-store logic.
- Expand behavioral and property tests and repair TypeScript 7 mutation testing support.
- Local verification passed all nine typechecks, the production web build and root, web, contracts, Flue and runtime-config suites. Mobile retains one known native-core baseline failure.
- Real browser, live TUI and device behavior remain unverified.

## 4.0.16

- Add an interactive Diagram workbench for building and explaining relationship graphs (concept maps, cycles, process flows, system design interviews) on web and mobile, with structural checks the tutor reviews against the original brief and criteria.
- Offer GPT-6.1 Sol through a Not Organic account, asking for consent before first use, and route account-hosted web search and fetch through Not Organic.
- List Not Organic first in the model picker and show it before sign-in.
- Skip the onboarding sign-in step for learners who are already signed in, and start sign-in directly otherwise.
- Use dropdowns for pronouns and languages, and record an optional fluency for each additional language.
- Add a device-voice option for spoken chat replies, and make dyslexia-friendly mode use Atkinson Hyperlegible and enable spoken replies.
- Ask for weekly study time in hours instead of minutes.
- Send purchases to the Not Organic waitlist when checkout is unavailable.
- Fix the Live voice relay in standalone server builds.

## 4.0.15

- Tell the tutor when each learner message was sent and how long since the previous one, so it can reorient learners returning after days or weeks and reason about dates and deadlines.
- Show best-effort replies that did not pass every review check inside a "Not fully verified" card, and show withheld turns as a distinct card instead of plain text.
- Fix a reload during drafting re-sending the last interactive learner response and restarting the reply.

## 4.0.14

- Release ordinary usable replies in one attempt when semantic scores are uncertain; allow only one repair for concrete semantic failures before best-effort text.
- Remove mandatory activity comparisons; request text-only recovery at attempt three, reserving attempts four through ten for unusable output.
- Scope domain reviews and add content-free attempt histograms and observed percentile diagnostics.
- Deliver coding-challenge submissions and test results to the tutor context, with a visible working timer and replayable receipts.

## [Unreleased]

## [4.0.13] - 2026-10-12

### Changed
- Hide draft reviews, tool internals, and technical error details unless developer chat details are enabled.
- Let developers inspect completed draft answer text in an ephemeral view that clears when disabled.

### Fixed
- Accept complete OpenUI fences with Windows line endings or trailing whitespace.
- Retry incomplete interactions within a bounded budget and remove failed inert blocks from normal chat while preserving their source and errors in developer mode.
- Report hosted provider connections without waiting for unrelated local credential checks.

## [4.0.12] - 2026-10-12

### Fixed
- Return the best usable response when draft reviews exhaust their attempt budget, retaining review concerns in diagnostics.
- Reserve the final attempt for a text-only answer when earlier drafts contain unusable tool calls, without exceeding ten generations.
- Preserve cancellation and tool validation across web and mobile recovery.

## [4.0.11] - 2026-10-12

### Fixed
- Prepare the pinned Android ONNX dependency for Gradle 9 without the removed VersionNumber API.
- Includes all changes from 4.0.8 through 4.0.10; native build compatibility blocked their downloadable releases.

## [4.0.10] - 2026-10-12

### Fixed
- Update desktop signing configuration for the installed Electron packager while preserving SHA-256 and DLL/native-module signing.
- Includes all 4.0.8 and 4.0.9 changes; those downloadable releases were blocked by packaging compatibility issues.

## [4.0.9] - 2026-10-12

### Fixed
- Resolve shared P2P runtime dependencies from the installed workspace when staging desktop installers on clean release runners.
- Includes the complete 4.0.8 changes; its downloadable release was blocked by the packaging prerequisite.

## [4.0.8] - 2026-10-12

### Added
- Background activity learning, online decision-policy controls, and learner evidence integration across web and mobile.
- Account-backed knowledge sources and optional public learning profiles.
- A Textbook workshop for terminal components, refreshed documentation captures, and tabular-policy benchmarking tools.

### Changed
- Retain eligible teaching drafts, select the best available response, and retry within a ten-attempt budget.
- Combine complementary eligible drafts into a new response that receives an independent review.
- Refresh terminal navigation and transcript rendering, dependencies, and release build tooling.

### Fixed
- Publish reviewed replies as content events so they appear in durable chat history instead of leaving only a review receipt.
- Review complete model responses rather than truncated or empty generations, preserve eligible replies when later attempts time out, and explain generation or review failures.
- Improve account credit recovery, diagnostic routing, and learner-policy evidence handling.
- Read hosted provider connection status from the refreshed Not Organic session and list the hosted model in settings.
- Hide unavailable course tools and preserve actionable course-service errors.

## [4.0.7] - 2026-09-28

### Fixed
- Send landing, pricing, and download app-entry links directly to the chat homepage, preserving course and lesson queries.
- Stage only the actual desktop target's ONNX native runtime, including cross-architecture packaging.
- Compress offline installers with maximum compression and reject Linux assets at or above the release size limit before upload.

## [4.0.6] - 2026-09-28

### Fixed
- Render the chat application directly at `chat.keating.help/` while preserving existing `/chat` links.
- Separate landing-site and application navigation, including documentation and blog app-entry links.
- Keep site and app service-worker shells in separate caches while retaining offline model downloads.

## [4.0.5] - 2026-09-28

### Fixed
- Resolve the shared Julia tokenizer from the web package in isolated hosted builds.
- Stage the installed ONNX runtime dependency closure correctly when Bun hoists desktop dependencies.

## [4.0.4] - 2026-09-28

### Added
- Julia 1 as an experimental, separately selected local decision model for typed Choice, Score, and Noul reviews, with pinned verified downloads, independent runtime identities, and local previews.
- Julia CPU execution for desktop and Android, browser WASM execution, and model weights bundled with the offline desktop edition.
- A reproducible Julia comparison against retained decision-model runs, preserving full distributions, failed-request denominators, and authored-label provenance.

### Changed
- Keep tutor and decision-model memory use exclusive on mobile and desktop; bound phone decisions to a strict 1,024-token context with four CPU threads.
- Retain matching calibration and validation requirements before local decisions can change learner records.

## [4.0.3] - 2026-09-28

### Added
- Gemma 4 E4B as a native offline tutor alongside MiniCPM5, with verified model downloads and image/WAV input through LiteRT.
- Bonsai 2 27B as a desktop offline option with its pinned Prism runtime, verified weights and image projector, cancellable generation, and model unloading when switching tutors.
- Direct chat-menu links to benchmarks, upcoming learning, and live sessions.

### Changed
- Serve separate app and landing builds in production; keep usage, benchmarks, courses, and learner tools on the chat hostname.
- Bound Android offline context, output, CPU threads, and attachment memory for a Pixel 10 baseline; keep local model downloads explicit.

### Fixed
- Retain the benchmark route in bundled app builds.

## [4.0.2] - 2026-09-28

### Added
- Judgement model setup guidance, direct setup links from unavailable reviews, and clearer hosted and on-device choices.
- An app-only build target for chat and learner features, CLI, and TUI, with runtime asset allowlisting and package size validation.

### Changed
- Build npm and desktop packages without landing pages, publication routes, videos, reports, or duplicate browser output.
- Preserve the full hosted website as the default build target.

### Fixed
- Configure the chat subdomain's explicit DNS and ownership records and verify its Railway TLS certificate.

## [4.0.1] - 2026-09-26

### Added
- Optional Anki interest import and profile proposals, with explicit review before applying learner preferences.
- Source-bound teaching draft and lesson-plan reviews, active-work evidence, and clearer judgement state and diagnostics.
- Subject-aware local Needle routing, prompt-adherence tooling, and context-window evaluation reports.
- Narrated launch and feature films, captions, refreshed mascot frames, and updated learner documentation.

### Fixed
- Restore the landing launch-film player and start audible playback directly from the watch action.
- Preserve pending chat turns during account/provider recovery, improve model selection, and expose local-model failures with useful diagnostics.
- Keep original artwork out of staging upload archives while retaining prepared runtime assets; report Railway upload errors from both output streams.

### Changed
- Synchronize CLI, web, mobile, and desktop versions to 4.0.1.
- Require verified platform signing before publishing Windows and macOS desktop installers.

## [4.0.0] - 2026-09-19

### Added
- GPT Live (`gpt-live-1`) as a Not Organic account-backed Live option, with a fixed authenticated WebSocket relay, bounded PCM audio, captions, explicit consent controls and session spending ceiling. Production gateway configuration and consent deployment are required.
- Managed desktop Needle installation with verified pinned assets, progress, cancellation and removal; persistent app-data storage and a dedicated local worker replace the need for a manually configured Python runtime.
- Separate source-grounded mastery, retention and urgency harness datasets with grouped comparisons; verified retention/urgency fits can be installed in web and mobile Settings while the failed mastery candidate retains the incumbent rule.
- Independent judgement settings and typed Noul, Choice, and Score reviews through Not Organic, with concrete model provenance, cancellation, abstention, and separate local and hosted calibration.
- Explicit chat-inspector acceptance of a reviewed teaching direction for one next reply, with source and configuration guards and teacher-authored wording.
- Durable MAP-Elites records from fresh training runs, retained across queue pruning and reused in proposal generation, with full judge calibration identity and unchanged promotion gates.
- Save-first answer review, generated lesson-plan review, course authoring and selected-submission review, and explicit course-search reranking. Model proposals remain separate from final learner records and accepted feedback.
- Stable course-search control items stay outside model review and retain their keyword positions. Only eligible slots in the original shortlist can be reordered; cohort membership follows course/item identity across searches and revisions.
- Prerequisite-aware readiness review in CLI/Pi, web Coming Up, and mobile Learn. Saved answers, due work, exact plan bindings, and recorded prerequisite completion ground suggestions; unknown graphs and uncalibrated decisions abstain.
- Developer judgement diagnostics tied to replies, review operations, and separately opted-in live transcripts, including lifecycle, source model, raw distributions, timing, usage, and application status.
- Offline calibration fitting with independent fit and validation groups, reliability reports, and exact-hash artifact verification. Web and mobile Settings can import, reverify, and remove device-local calibration without changing review consent.
- Optional pre-answer predictions in canonical web, mobile and terminal practice quizzes, linked after answer commit to deterministic correctness and in-app hint use, with device-local evidence export. Terminal hints now require an explicit reveal action.
- Source-bound terminal quiz datasets and offline fitting: recheck completed answers, keep duplicate tasks in one group, compare a depth-three tree with raw estimates, and try a pinned ensemble only after the tree passes.
- Native desktop closed-label scoring and local Cactus Needle retrieval for the CLI/Pi learner-context path, with exact source spans and explicit unavailable behavior.
- Native mobile Needle recall with a verified optional model download, exact earlier learner excerpts during replies, and explicit Library search by meaning. A shared bounded index preserves source offsets and cancels stale work; desktop builds now include the fixed local embedding bridge.
- Optional background CLI memory admission from exact Needle quotes, requiring separately fitted worth/category gates. Private proxy provenance, guarded source snapshots and ranked capacity limits protect explicit and noncomparable memories.
- Optional structured onboarding, declared learner preferences, accessibility controls, and a resumable interface tour.
- Private CLI learner-event records and mobile reward/export joins with source-message binding, timing, explicit-feedback precedence, and separate inferred proxy signals.
- Research tooling for native teaching episodes, original-token capture, source supervision, observer features, contextual rewards, action search, and reproducible update/report workflows.
- Inspectable research reports and analysis notebooks covering dataset sources, learner trajectories, model generations, probes, calibration, and benchmark limitations.

### Changed
- Integrate the independent judgement runtime into teaching evolution, training exports, trajectory rubrics, prompt evaluation and pinned browser prompt evolution, and optional pre-generation spend review while preserving both independent promotion gates.
- Keep model estimates labelled as proxies and missing retention, transfer, or calibration unknown. No measured production calibration dataset is bundled.
- Make review operations reject changed source documents, settings, model identities, and calibration artifacts, including non-cooperative late responses.
- Extend canonical learner records and submission handling consistently across web, mobile, and terminal surfaces, including durable document timestamps and resumable training exports.
- Refresh documentation walkthroughs, video demonstrations, searchable captions, and the research report experience; retire the superseded demo tapes and assets.
- Expand native Devenv research tasks and synchronize every release version surface to 4.0.0.

### Fixed
- Serialize Not Organic tutor requests with the supported system role, avoiding rejected developer-role requests while preserving tool and authentication headers.
- Keep learner profiles and quiz records isolated, preserve model-download progress and recovery state, and route supported Strudel activities through their runnable surface.
- Submit and restore moved ordering answers correctly on mobile, using shared objective grading across web and mobile.
- Preserve exact multiline calibration questions and reject malformed, oversized, stale, or mutated evidence before it can become an actionable review result.
- Include the shared review and calibration dependency closure in generated NodePod sources, with explicit host-only boundaries for evaluation and account authority.
- Keep version drift checks read-only and remove obsolete video embeds from archived blog entries.

### Release notes
- This release brings together all accumulated source, application, research, documentation, and public-asset changes. The [4.0.0 article](docs/blog/keating-4-0-0.md) explains the full scope and evidence limits.
- Benchmarks and synthetic learner experiments do not establish human learning effectiveness. Sol comparisons, broader performance work, and unfinished cascade capabilities remain explicitly tracked in the implementation ledger.
- Manual, browser, and physical-device verification remain with the user. Publishing and platform release artifacts have their own verification boundaries.

## [3.15.1] - 2026-09-10

### Added
- Visual guide and multi-layer walkthroughs on `docs.keating.help` (`/visual-guide/`) with embedded videos across all seven architectural surfaces.
- Inline video walkthroughs and cross-references across Getting Started and Learning documentation.
- Semantic video schema, styling, and search index integration for video demonstrations in the static documentation generator.

## [3.15.0] - 2026-09-10

### Added
- Native MiniCPM5 offline tutoring on desktop and React Native, with bundled LiteRT runtimes and an optional verified model download that can be paused, resumed, and removed.
- Separate full offline Linux desktop installers containing the model weights, alongside the standard smaller installers.
- Offline setup controls and clear recovery messages for unsupported devices, missing models, interrupted downloads, and text-only input.

### Changed
- Make MiniCPM5 the primary browser model through Hugging Face Transformers.js and its ONNX export.
- Use the same pinned MiniCPM5 int4 LiteRT artifact on desktop and mobile, with native Android build support for the SDK's Java 21 requirement.

### Fixed
- Prevent text-only models from silently dropping audio attachments when nearby text is not a transcript of that recording.
- Preserve structured conversation history and cancellation when running native offline inference.

## [3.14.1] - 2026-09-09

### Fixed
- Pin Electron to the tested 33.4.11 runtime so Linux installer builds resolve its version when dependencies are hoisted outside the staged application.
- Complete the 3.14 feature release after the initial installer workflow failed before publication.

## [3.14.0] - 2026-09-09

### Added
- Interactive Keatingbot companions with authored study animations, chat draft shortcuts, and new artwork across courses, tutorials, loading, and the homepage.
- Named learner profiles with separate sessions, goals, practice history, and onboarding, plus evidence-backed learner memory and context carried into new sessions.
- Native desktop workspace and process tools, desktop-aware onboarding, and Linux AppImage, DEB, and RPM release packages.
- Audio and video response tasks with shared activity contracts and explicit web handoff on unsupported surfaces.
- Learning case-study reports, benchmark fixtures, and reproducible analysis and training utilities.

### Changed
- Move browser conversations onto the Flue runtime with persistent NodePod state and account-scoped teaching context.
- Compress runtime artwork as AVIF while preserving original PNGs; load mascot sequences on demand and respect reduced motion.
- Improve provider setup, search results, diagnostics, tutorial navigation, and desktop workspace controls.
- Restore interactive teaching documents, objective grading, submission feedback, and readable confirmations in the terminal.

### Fixed
- Show learner messages immediately while credentials and model preparation are pending, preserving them through cancellation or failure.
- Coordinate service-worker navigation, recover failed NodePod startup, and separate cacheable assets from HTML and authentication routes.
- Harden OAuth callback handling and desktop credential lifecycles, including temporary session storage when encrypted storage is unavailable.
- Preserve speech settings, provider visibility, and learner state across application surfaces.

## [3.13.1] - 2026-09-06

### Fixed
- Keep PDF navigation outside the PWA app fallback so the production paper opens correctly after the service worker takes control.
- Pin the tested Pi runtime dependencies so fresh npm installs retain the `AuthStorage` API used by the CLI.
- Require Node.js 22.19 or newer, matching the installed Pi runtime dependencies.
- Verify lesson generation and persisted learner checks from a clean package installation before npm publication.

## [3.13.0] - 2026-09-06

### Added
- A new download page with real mobile screenshots, platform and processor selection, verified release assets, and direct download links.
- Interactive exam, language-practice, simulation, coding, and music activities, with shared learner contracts and mobile rendering support.
- Course task assignment and submission attachments, delivery status, and review controls.

### Changed
- Rework the session library, saved-session switching, flashcard practice, timed quizzes, sandbox presentation, and shared activity rendering.
- Unify select controls across settings, courses, live teaching, and trajectory review, with additional component stories and interaction coverage.
- Include the updated teaching-evolution paper and regenerate its source manifest for the complete application release.

### Fixed
- Preserve session metadata and learner progress across session switches and activity completion.
- Improve speech playback cancellation and language-practice persistence, and capture NodePod process output consistently.
- Serve the download screenshots, audio, textures, and vendored activity assets with their matching application changes.

## [3.12.0] - 2026-09-06

### Added
- Teaching benchmarks that execute the real Pi and browser teaching tools against a fixed, versioned case suite, preserving episode evidence and explicit execution failures.
- A teaching improvement loop with persistent hypotheses, immutable skill revisions, paired validation, single-use holdouts, and activation gates for critical criteria and task-family regressions.
- Independent learning checks for fractions and loop bounds, with pretests, immediate checks, delayed retention, transfer, and explicit assistance and missing-data records.

### Changed
- Report observed learner outcomes separately from feedback proxies; keep missing retention and transfer evidence unknown and benchmark objectives independent of policy weights.
- Activate validated prompt revisions in new sessions when they match the selected persona. Legacy policy and prompt evolution now produce unvalidated proposals.
- Replace topic-based `auto-improve` with case-suite experiments; use `auto-improve --cases <json>` for an independent case pack. `--force` bypasses cooldown only, never holdout reuse protections.
- Update the research paper with the current architecture, WikiSkill-inspired method, reproduced historical diagnostics, and evaluation plan. The paper does not claim live-provider improvement or demonstrated human learning gains from the new loop.

### Fixed
- Isolate browser evaluation storage from learner sessions and clean it up after experiments.
- Include the base teaching prompt and verify the new runtime modules in standalone release bundles and npm packages.

## [3.11.0] - 2026-09-05

### Added
- Tavus live teaching on web and mobile through account-authenticated Not Organic access, with lesson context, transcripts, and teaching tools.
- Mobile Not Organic sign-in with native device keys, protected refresh credentials, and an account screen.
- Deliberate still-image sharing for image-capable realtime models, with separate image and live-video controls.
- Shared account-evolution contracts and an all-surface Devenv development workspace.

### Fixed
- Clean up cancelled or failed live-call allocations, leave the media room immediately on end, and bound provider cleanup requests.
- Prevent delayed mobile credential refresh or login responses from restoring a signed-out account or replacing a newer session.
- Register production Tavus API routes so requests reach the authenticated handlers instead of returning the app HTML.

### Changed
- Use `bun pm version` for release versioning and remove the Bumpy dependency.
- Consolidate shared pedagogy, retry, source-edit, setup, and review-label logic across terminal and browser surfaces.

## [3.10.2] - 2026-08-27

### Fixed
- Added cross-provider web search fallback so models without native search can use a configured OpenAI, Gemini, or Anthropic key.
- Rendered model-generated `\(...\)` and `\[...\]` LaTeX delimiters correctly in chat and added canonical math-format examples to the system prompt.

## [3.10.1] - 2026-08-27

### Fixed
- Prevented browser storage quota and availability failures from aborting model responses by compacting stream events, pruning bounded stale auxiliary sessions, and continuing with shared page-local state.
- Coupled saved-session deletion to auxiliary event cleanup and added deterministic quota and memory-pressure invariants that protect active sessions and pending deliveries.

## [3.10.0] - 2026-08-26

### Added
- Added deterministic interaction contracts for every Artifact Atlas archetype, mode, preset, and folded legacy surface, and wired the checker into the canonical devenv and pre-commit workflows.

### Changed
- Consolidated the Artifact Atlas from seventeen shallow specimens into five stateful learner-facing archetypes with meaningful controls, causal feedback, multiple modes, and domain-specific presets.
- Demoted streamed `LearningAnimation` authoring from OpenUI so static explanations, concept maps, and images remain the default, while reserving the explicit `animate` tool for learner requests for motion.
- Advanced the shared cross-surface rendering fixture pack to version 3 across web and mobile.

### Fixed
- Preserved historical `LearningAnimation` session content as an inert trusted-surface handoff without mounting or executing authored HTML.

## [3.9.0] - 2026-08-26

### Added
- Added a self-contained Sacred-inspired OpenTUI experience with searchable model selection, models.dev-backed provider metadata, in-place API-key and subscription authentication, OpenAI Codex login, and hosted Not Organic account commands without leaving the terminal workflow for a separate Pi login.
- Added explicit local debug services to the web app and OpenTUI for inspecting provider-bound system prompts, messages, tools, token estimates, lifecycle hooks, retries, tool-call payloads and failures, recent RPC events, and sanitized process diagnostics, with safe and raw report exports.
- Added bounded `@path/to/file` references in the terminal composer so local text files can be included directly in a model turn with visible validation and size limits.
- Added a keyboard-first first-run tour and profile flow with learner names, built-in portraits, initials, local image rasterization, replayable setup, and an animated Keating stereogram.
- Added an explicit OpenUI-to-OpenTUI portability assessment covering current parity, honest terminal degradation, remaining gaps, and implementation priorities.

### Changed
- Updated React Grab to 0.2.0 and integrated it with explicit local web debug mode so component inspection and hook/session diagnostics are available together without enabling production telemetry.
- Reworked the terminal transcript, session tree, action bars, dialogs, onboarding, and provider/model settings around a consistent keyboard and mouse interaction grammar.

### Fixed
- Preserved writable IndexedDB test globals across the shared Bun web-test process so storage, learner-record materialization, and LightningFS coverage run reliably in the complete suite.

## [3.8.1] - 2026-08-25

### Fixed
- Replaced the horizontal lockup browser favicon with a mascot-head derivative that remains recognizable at browser-tab sizes against both light and dark browser chrome.

## [3.8.0] - 2026-08-25

### Added
- Added a pedagogy-first trajectory review workspace for annotating learner and model turns, reviewing text and native artifacts, comparing exact model candidates, recording rubric evidence and a preferred correction, and exporting approved SFT, DPO, and KTO datasets.
- Added a strict versioned public-share contract for curated trajectories, artifacts, anchors, regions, fingerprints, and final review annotations, plus a read-only shared trajectory workspace that preserves the complete published teaching context.
- Added a public Not Organic PKCE client with a state-bound authorization callback and DPoP-bound browser capabilities for hosted inference, usage, and provider-hosted checkout when a deployment supplies the complete public configuration.
- Added an interactive Artifact Atlas covering 17 pedagogical artifact interfaces with executable contract checks for every variant and interaction.
- Added canonical Keating lockup assets for web favicons, PWA installation, Apple touch identity, Android adaptive icons, and mobile splash screens.

### Changed
- Made hosted-credit pricing truthful across deployment states: unavailable checkout presents a waitlist, incomplete account setup presents provider connection, and only a fully configured connected client offers checkout.
- Expanded shared course and session presentation to retain curated trajectory artifacts and review evidence while keeping public views read-only.
- Normalized GSAP before generated Hyperframes scene scripts and kept the inline control bridge inside the sandboxed player.
- Added reproducible environment-documentation and artifact-atlas checks to the canonical devenv and pre-commit workflows.

### Fixed
- Prevented missing, duplicate, or late-authored GSAP tags from breaking generated Hyperframes scenes.
- Kept valid portable and compressed share links usable when local cache quota is exhausted, and surfaced storage or decoding failures explicitly.

### Security
- Restricted public trajectory projection to reviewed wire fields, rejecting executable artifact bodies, per-turn timestamps, dangling or cyclic references, invalid media targets, and mismatched content fingerprints.
- Bound browser provider authorization to PKCE state and a non-extractable DPoP key while keeping product assertions, wallet authority, and provider credentials outside the public client.

## [3.7.0] - 2026-08-16

### Added
- Added a bounded Mobile Workspace for editing a small source tree layered over the trusted app. Changes are staged as visible proposals with declared capabilities, validated before activation, recorded with activation receipts, and reversible through rollback.
- Added shared mobile-workspace contracts and persistence for base trees, overlays, file hashes, activation status, and recovery state.
- Added browser learner sync with IndexedDB-backed device identity and account-key storage, chunked encrypted learner snapshots, source revisions, a GUN transport/relay, and a coordinator for portable cross-device state.
- Added hosted notebook execution for Python and TypeScript through the authenticated Not Organic gateway, including execution-policy selection, source/run PDS snapshots, bounded request validation, and run polling.
- Added a guide for publishing Keating blog posts as Standard.site records in an AT Protocol repository.

### Changed
- Made streamed JavaScript, TypeScript, and Python code blocks editable and runnable. Small TypeScript and JavaScript snippets run locally when possible; Python and larger or unsuitable runs use the hosted notebook path when online, with visible output and failure states.
- Aligned the 3.6.1 version across the CLI, desktop, mobile, web, browser-agent, and design package surfaces, including application metadata and release links.

## [3.6.0] - 2026-08-14

### Added
- Rebuilt the OpenTUI learner experience with searchable model selection, onboarding, Courses, sharing, activity feedback, editor modes, and branded Unicode/ASCII presentation.
- Added reproducible `similarity.ts` analysis and Stryker mutation-testing tasks to the canonical devenv workflow.
- Added installable PWA icons and stronger web feature, tool-lifecycle, and browser-tool contract coverage.

### Changed
- Consolidated shared pedagogy, goal, benchmark, card, telemetry, and live-speech lifecycle logic across runtime surfaces.
- Refreshed the web Pi model catalog and replaced order-dependent model lookup with Fuse.js fuzzy full-text search across names, IDs, providers, and APIs.
- Expanded reasoning controls for the latest Pi `max` thinking level.

### Fixed
- Made missing or terminated tool results fail visibly instead of appearing successful, while preserving retry and recovery paths.
- Tightened TUI RPC actions, session metadata and forks, web-search rendering, speech cleanup, and analytics event handling.

## [3.5.0] - 2026-08-12

### Added
- Redesigned the public landing experience around an expressive learning journey, product screencasts, and an automatic CRT product slideshow.

### Changed
- Simplified the CRT showcase to a presentation-only image sequence while preserving pause-on-hover, focus handling, and keyboard navigation.
- Runs the production Nitro server on Node 24, matching Nitro's generated Node WebSocket adapter and the release workflow runtime.

### Fixed
- Prevented scrambled heading text from changing line geometry and rapidly shifting the page during animation.
- Restored the Keating mascot and related landing imagery in production by tracking the brand assets referenced by chat, Live, and the landing page.
- Made missing brand assets return a real 404 instead of a gzip-compressed HTML 200 response.
- Added `Cache-Control: no-transform` to production responses so Railway's edge does not rewrite encoded response bodies that Firefox may reject as corrupted content.

## [3.4.1] - 2026-08-11

### Fixed
- Fixed Railway web image builds by copying the shared `@keating/learner-contracts` package into the build stage before Bun resolves the web app's local file dependency.

## [3.4.0] - 2026-08-11

### Added
- Added shared `@keating/learner-contracts` and `@keating/design-contract` packages so web, mobile, desktop, and terminal surfaces use the same portable learner records, OpenUI documents, capabilities, semantic colors, typography, spacing, and state roles.
- Built out the native mobile learner product with durable repository migration and recovery, portable import/export, provider-native tool loops, model discovery, rich Markdown/Mermaid/OpenUI rendering, Courses, decks and review, study progress, usage insights, session lineage, and draft-preserving recovery.
- Added a packaged Electron runtime that boots the real Nitro application on loopback, keeps credentials in an OS-backed vault, validates IPC/navigation/permission boundaries, supports OAuth callbacks, and carries its own Bun runtime in standalone release archives.
- Expanded `keating tui` into a durable terminal learner surface with session browsing, library, review, settings, interactive documents, filesystem journaling, PTY/RPC transport, and explicit handoffs for graphical or browser-only work.
- Versioned the benchmark trace archive, curated dataset, evaluated policy, deterministic study-analysis outputs, and regenerated paper so the reported model-to-model results can be reproduced from repository evidence.

### Changed
- Reworked Courses into a unified read, discuss, review, and build workspace with course assembly, Anki import, search, comments, reactions, artifact management, authenticated material storage, and clearer role and consent handling.
- Unified browser conversation state, learner records, OpenUI source handling, storage, and tool capabilities around durable receipts and shared cross-surface contracts.
- Updated web search rendering to preserve citations and provider failures as visible conversation content instead of collapsing them into success-looking fallbacks.
- Updated the release workflow to verify and bundle the embedded Bun runtime used by standalone terminal archives.

### Fixed
- Preserved learner drafts, attachments, interactive answers, and retry paths across provider failures, cancellation, backgrounding, and settings recovery on mobile and web.
- Tightened OAuth refresh/token handling and removed the obsolete duplicate OpenAI Codex callback route.
- Hardened desktop lifecycle, credential, external-navigation, permission, and packaged-runtime behavior with focused acceptance tests.

### Security
- Kept desktop secrets behind a validated preload/IPC boundary and restricted external navigation, permissions, deep links, and OAuth callback handling.
- Kept course credentials and protected material access scoped to authenticated server or native session boundaries while retaining explicit teacher-access consent.

## [3.3.0] - 2026-08-08

### Changed
- Live mode is no longer a parallel product: it now lives inside the chat panel as a recurring full-screen live conversation, while `/live` becomes a pre-flight page that checks key, model, and camera defaults before stepping into the call. The chat composer gets separate Dictation and Live buttons instead of one button whose meaning depended on an invisible setting.
- The chat header now shows the active model with a one-click opener to the model selector, so the model framing the whole conversation is visible without opening settings.
- Camera and screen-sharing video can be attached, replaced, or dropped mid-session; camera buttons can flip between front and rear (with an exact-device picker), and mic muting now gates provider input without tearing the session down.
- Every live-session failure is classified once into an actionable kind (missing key, auth, model unavailable, rate-limit, mic/camera/webcam denied, screen denied, vision unsupported, network, unsupported provider) with offered recoveries — retry, switch model, open the right settings tab, or fall back to dictation — instead of showing the raw provider error string.

### Added
- `web/src/components/live/` — `use-live-session.ts` hook, `LiveConversation.tsx`, and `LiveVisualizer.tsx`: a single stateful runtime shared by the page, the dialog, and the chat panel's live button.
- `web/src/keating/live-models.ts` — an opinionated live-model catalog with recommended/capable/legacy grades and an explicit fallback order, so a retired preview model id recovers into the next working model instead of dead-ending.
- `web/src/keating/live-errors.ts` and `web/src/keating/live-audio-level.ts` — pure classification and RMS metering, unit-tested without a browser or socket.
- Video capture now surfaces camera facing, on-ended events (browser "stop sharing" chrome, unplugged devices), and `listCameras()` for a picker, and no longer drops screen-share frames when the tab is hidden.
- `SYSTEM.md`: the tutor system prompt was rewritten for autonomous tool use — the learner profile/summary is loaded at session start, the full tool catalog is documented, and the tutor is instructed to never ask the learner to run commands.

## [3.2.0] - 2026-08-06

### Changed
- Browser model downloads now aggregate progress across every file instead of following the newest one, so the bar no longer rewinds each time a shard starts, and report transferred size, transfer rate, and a coarse ETA. A separate indeterminate "Preparing model…" state covers cached loads and on-device graph compilation, and the bar carries `role="progressbar"` with live values.
- Quieted routine browser-model console output: the store no longer logs load start/ready, and the ONNX runtime log level is pinned to errors.

### Removed
- Cut the browser model list to three verified entries: LFM 2.5 2.6B, Gemma 4 E4B, and Gemma 4 E2B. The Bonsai 27B GGUF, Maple Preview, and Gemma 4 E2B QAT entries could never load — GGUF and safetensors are not ONNX, and the QAT repo's q2f16 weights fail ONNX Runtime's 4-bit/8-bit `MatMulNBits` limit with "bits must be 4 or 8". Sub-4-bit exports now get a legible error instead of the raw kernel message.

### Added
- `docs/browser-models.md`: the four requirements a model must meet to run in the browser, measured download sizes for every candidate evaluated, verified-loadable models queued for later (LFM2 1.2B, Bonsai 8B/4B/1.7B), and what was ruled out and why (Gemma 12B, Maple, Bonsai 27B, the ternary and QAT exports).
- Cancel button on an in-flight browser model download. `from_pretrained` takes no abort signal, so the store routes transformers.js's `env.fetch` hook through an `AbortController` — cancelling stops the transfer rather than just hiding the bar.
- Delete control on any browser model with cached weights, showing what it occupies and freeing it from the Cache API on confirm. Deleting the live model unloads it first so GPU memory is released too.
- Synchronized runtime metadata and package manifests to `3.2.0` across root, web, mobile, package, and bundled artifact entry points.
- The default browser model is now LFM 2.5 2.6B (1.55 GB) rather than Gemma 4 E4B (~5.2 GB), so a first run costs a third of the download. It is text-only; the Gemma entries remain for the multimodal path.

## [3.1.1] - 2026-08-06

### Added
- Added new browser model registry entries for LFM 2.6B, LFM 2.5 1.2B, Bonsai 27B, and Maple Preview, alongside existing Gemma 4 options, with usage notes and download size metadata for on-device selection.

### Changed
- Updated browser model selection plumbing so model-specific state is tracked end-to-end (`selector` → stream execution → session dispatch), including explicit default fallback handling and per-model loading.
- Synchronized runtime metadata and package manifests to `3.1.1` across root, web, mobile, package, and bundled artifact entry points as part of the release.

### Fixed
- Fixed browser model status behavior to show loading/error readiness for the currently selected model row rather than stale global loading state.
- Fixed browser model inference failures to include actionable model-specific error messages in stream payloads and console output.

## [3.0.0] - 2026-08-04

### Added
- Added authenticated course workspaces with a course library, role-aware membership, consent controls, invitation links and QR joining, shared lessons and notes, submissions, realtime conflict handling, and an optional Pear peer-to-peer mirror.
- Added the **Coming Up** study board, which unifies due flashcards, verifications, learner priorities, and spaced-repetition evidence into actionable lanes with completion controls.
- Added safe Anki `.apkg`, CSV, and TSV import/export support, preserving stable deck, note, and card identities while omitting unsupported active media.
- Added a rebuilt terminal teaching cockpit with model, thinking, session, and busy status; typed transcript rendering; lesson and artifact rails; history; and a searchable command palette.
- Added an AT Protocol blog surface and Standard.site publication workflow, including discovery routes, a dry-run publisher, and explicit deployment configuration.
- Added feature-led landing and product-tour surfaces for the web classroom, live multimodal teaching, Courses, Coming Up, publication, CLI artifacts, and the new TUI.
- Added capability-aware model selection, live transcript improvements, and an explicit retry action for failed image generation.

### Changed
- Reorganized primary navigation and landing content around the complete Keating product, with responsive header behavior across phone, tablet, and desktop widths.
- Replaced coupled course-workspace `useState` groups with typed reducers and consolidated shared flashcard, storyboard, and local-setting contracts after a repository-wide `similarity-ts` review.
- Consolidated persisted React settings behind a stable `useSyncExternalStore` adapter so model, speech, and interface preferences share one typed synchronization path.
- Upgraded learner state from schema 2 to schema 3 to persist Coming Up priorities and Anki identities; existing state migrates with safe empty defaults.
- Namespaced the canonical devenv tasks under `keating:*`; topic-bearing tasks now accept `--input topic=<topic>`, while direct CLI commands remain available for positional workflows.
- Expanded production release validation to test, build, verify synchronized versions, inspect the npm archive, and produce native Linux and macOS archives for x64 and arm64 runners before publication.

### Fixed
- Fixed pending OAuth handoffs and subscription authentication recovery across production redirects.
- Fixed persisted settings snapshots changing identity without a notification, which could cause unnecessary React rerenders and subscription loops.
- Fixed crowded intermediate-width headers where navigation, actions, and account controls competed for space.
- Fixed course sharing projections exposing identity and private learner metadata to the optional peer mirror.

### Security
- Reduced Pear course projections to identity-neutral shared content and excluded private activity, consent, progress, comments, and unshared submissions.
- Kept course authorization, durable session resolution, hosted-provider credentials, and publication credentials on server-side boundaries.

## [2.10.0] - 2026-08-03

### Added
- Added structured browser-tool argument validation with nested object and array checks, explicit required and optional parameter guidance, enum/default documentation, and classified execution errors.
- Added visible Hyperframes diagnostics for runtime exceptions, rejected promises, blocked dependencies, and animations that load without a controllable timeline.
- Added responsive scaling and centering for fixed-size Hyperframes compositions inside chat and artifact iframes.

### Changed
- Expanded the model chooser search control across medium layouts and gave it the dominant desktop column, with model/provider-aware placeholder copy and a keyboard-accessible clear action.
- Promoted legacy textual failure responses into real tool failures so the model, canonical event stream, and learner-facing tool cards receive the same failure state and actionable message.
- Migrated the repository's canonical development commands from duplicated `just` and `mise` definitions into `devenv tasks`, including build, test, web, mobile, CLI, release-hygiene, and git-hook commands.
- Deferred NodePod, its generated source bundle, and Lix sandbox loading until the browser sandbox is actually booted, and split heavyweight web dependencies into dedicated production chunks.
- Regenerated the NodePod boot source bundle after the tool-contract and runtime changes.

### Fixed
- Fixed the model search field becoming too narrow beside provider and capability filters on medium and large displays.
- Fixed authored 1920×1080 Hyperframes scenes being clipped rather than fitted to the responsive player.
- Fixed missing, malformed, unavailable, and failed tool calls being reported as successful results or reduced to a generic failure message.
- Fixed OAuth storage access typing after the `pi-web-ui` storage API became synchronous.

## [2.9.0] - 2026-07-31

### Added
- Added a dedicated `/live` surface for real-time multimodal teaching sessions, rendered as Keating's CRT monitor: the learner's camera or screen becomes the phosphor screen, with a boot-style status bar, live transcript, and an in-flight tool-call feed.
- Added full-duplex live voice sessions through OpenAI Realtime and Gemini Live, including interruption and barge-in, a shared tool-call lifecycle, and a provider-neutral canonical event stream so persistence and replay work regardless of provider.
- Added optional camera or screen-share vision for live sessions, with provider-aware routing (native video lane or sampled still frames) and luma-histogram dedup that drops static frames while still catching a page scroll or a hand entering frame.
- Added conversation seeding for voice sessions: recent text turns are replayed and the real Keating system prompt is adopted, so a live session continues the lesson rather than starting as a generic assistant.
- Added microphone capture on the audio rendering thread via an AudioWorklet (with a ScriptProcessorNode fallback), so React renders and tool execution no longer drop or glitch microphone audio.
- Added streaming progressive renders for image generation (SSE partial-image events) and live animation authoring shown from in-flight tool-call argument deltas.
- Added Speech settings for camera/screen source, frame rate, and Realtime reasoning effort, with capability-aware controls that explain themselves when a model lacks vision.

### Changed
- Refreshed the landing hero copy and call to action.
- Extended provider capability negotiation to resolve realtime tiers and decide how vision reaches each model.

## [2.8.0] - 2026-07-30

### Added
- Added runtime-derived system guidance that tells the model when live workspace inspection is connected, where Keating's bundled source is mounted, and when to inspect its own implementation before answering.
- Added a persisted **Open reasoning automatically** preference, separate from reasoning visibility and model effort, plus Storybook coverage for collapsed, manually opened, and preference-expanded reasoning disclosures.
- Added NodePod directory listing support for the composed workspace inspection tool.

### Changed
- Rebuilt the active system prompt when the workspace runtime initializes or changes, keeping live capability guidance outside evolvable persona prompts and preventing duplicate capability sections.
- Kept reasoning available but collapsed by default during streaming; learners can still open it manually or opt into initially expanded disclosures.
- Routed NodePod workspace listings, UTF-8 source reads, and diffs through the mounted `/workspace` VFS with normalized source paths.
- Regenerated the browser NodePod boot snapshot to match the live workspace contracts.

### Fixed
- Fixed browser-sandbox sessions advertising workspace inspection while the model remained unaware that it could inspect Keating's own source.
- Fixed composed NodePod inspection requests treating the sandbox like a remote host filesystem and failing to list or read the mounted source tree reliably.

## [2.7.0] - 2026-07-30

### Added
- Added an explicit model-facing catalogue for all five conversational Question formats and all eight scored Quiz formats, including selection guidance, type-specific controls, and a parser-valid mixed-format example.
- Added reciprocal links between prerequisite, follow-up, and related OpenUI study plans through stable plan identifiers.
- Added complete learner-profile hydration before the first model turn, including full session, goal, quiz, question-check, card-review, and flashcard evidence plus explicit coverage gaps.
- Added durable quiz-attempt evidence with stable result identifiers, answers, partial credits, timing, flags, pending open-ended questions, and merged model grades.
- Added Storybook coverage for open questions, mobile quizzes and recovery, quiz sessions, and linked multi-level plans, plus a canonical `just storybook` command.

### Changed
- Made canonical StudyPlans require at least two nested layers beneath each top-level area and expanded the model example into linked core and lab plans with concrete activities, outcomes, timing, and dependencies.
- Replaced capability activation and automatic continuation with a runtime-filtered tool set that exposes every currently supported schema from the first turn.
- Removed generic confirmation prompts for known trusted interactions while preserving fail-closed rejection for unknown tools, unsafe voice invocations, and untrusted-web code execution or destructive actions.
- Replaced confidence-weighted quiz scores with explicit partial-credit points and normalized objective plus model-graded open-ended evidence for learner profiles and reward exports.
- Improved narrow-screen quiz, result, recovery, and navigation layouts with wrapping content, scrollable sticky assessments, dismissible sessions, and mobile-safe touch targets.
- Updated generated NodePod runtime files and historical architecture prose to match the complete-context and immediate-tool model.

### Fixed
- Prevented incomplete streamed OpenUI statements from mounting partial questions or controls before their required fields arrive.
- Persisted asynchronous open-ended quiz grades into the original attempt and refreshed derived learner evidence after grading.
- Fixed linked study-plan navigation, default hierarchy disclosure, and empty-program OpenUI rendering.
- Fixed retry availability for model-unavailable and permission failures and clarified the recovery action as `Retry response`.

## [2.6.0] - 2026-07-26

### Added
- Added detailed, recursively nestable OpenUI study plans with durable leaf progress, concrete outcomes, time estimates, explicit prerequisites, and automatically derived dependency graphs.
- Added full-screen expansion for Mermaid diagrams across chat, Markdown, artifacts, and OpenUI, with keyboard dismissal and focus restoration.
- Added a prominent failed-response recovery card that retries the original prompt without making the learner reconstruct it.
- Added canonical OpenUI prompt examples for interactive questions and substantial lesson plans so the model reliably emits the live component grammar.

### Changed
- Replaced the legacy Dio/Bifrost hosted-model implementation with Not Organic's account-scoped DPoP provider contract, shared wallet, provider-owned checkout, and dedicated `/api/notorganic/**` routes.
- Reworked hosted-model settings, pricing, proxy routing, and deployment configuration around the Not Organic provider-owned account and wallet flow.
- Made lesson-plan prompts require multiple meaningful coverage areas, nested subtopics, outcomes, stable identifiers, and explicit dependency links instead of shallow checklists.

### Fixed
- Fixed failed assistant turns being difficult to retry by moving recovery out of the quiet message-action row and into an accessible alert with a primary action.
- Fixed wide Mermaid diagrams being constrained to an unreadably small inline viewport.
- Fixed release bundle and npm-package verification expecting the removed top-level Pi extension path instead of the current `dist/src/pi/hyper-teacher/index.js` entrypoint.

## [2.5.0] - 2026-07-22

### Added
- Added GPT Realtime 2.1 full-duplex voice around canonical conversation events, including interruption and barge-in handling, parallel tool-call lifecycles, reconnect state, and privacy-safe realtime telemetry.
- Added provider-capability negotiation and provider-native search routing for OpenAI, Google, and Anthropic, with explicit MiniMax client-adapter and citation semantics.
- Added shared, serializable generative UI documents and actions for quizzes, questions, goals, decks, images, scenes, and artifacts, with compatible web, Pi, and OpenTUI rendering paths.
- Added durable conversation replay with corruption-tolerant recovery, pending UI actions, checkpoints, and privacy-safe persistence that excludes audio and sensitive tool payloads by default.
- Added fail-closed tool authorization, untrusted-search provenance enforcement, and a bound visual confirmation flow for effectful operations.
- Added tailored tutor openings, topic categorization and topic-shift handling, and richer session insights across the existing learning and usage surfaces.
- Added a native Android client built with Expo and React Native, including secure provider-key storage, on-device lesson artifacts, offline-capable plans/maps/quizzes, and General Translation wiring for English Canadian and French Canadian locales.
- Added web General Translation wiring for the shared navigation/footer shell and local translation bundles for Canadian English and French.

### Changed
- Consolidated overlapping browser storage contracts and documented intentional browser, core, OpenUI, and TUI protocol mirrors through the similarity audit.
- Expanded the live MiniMax harness to verify a real Pi RPC tool call and assistant completion with `MiniMax-M2.7-highspeed` while keeping credentials out of output and persistence.
- Made reasoning display a separate UI preference from reasoning effort; reasoning cards now have an explicit disclosure arrow and render Markdown, math, tables, and code consistently with assistant messages.
- Made inline artifact previews optionally single-card so new lesson plans, maps, animations, and other artifacts can replace the previous preview instead of stacking in the chat chrome.

### Fixed
- Fixed French Canadian mobile localization being unreachable by letting `gt-react-native` resolve the device locale instead of pinning the provider to English Canadian.
- Fixed the chat nav artifact button so it toggles the artifact browser/side panel closed as well as open.

## [2.4.1] - 2026-07-18

### Added
- Added the initial realtime voice and interactive OpenTUI release foundation, including hosted web-search routing and a live MiniMax Pi RPC harness.

## [2.4.0] - 2026-07-17

### Added
- Added streamed OpenUI learning documents, lifecycle-aware learning surfaces, and a smaller capability-driven browser tool protocol that keeps learner-facing composition in the teaching response.
- Added the separate OpenTUI host, explicit browser/cloud/external/host runtime boundaries, recoverable interrupted turns, and a schema-validated training evidence archive.
- Added a mobile-first voice composer with press-and-hold dictation, a full-screen realtime conversation surface, keyboard switching, and provider-aware fallback between duplex voice and speech-to-text.
- Added proactive learner-context updates so the tutor can record observed motivations, communication preferences, learning style, strengths, and challenges as evidence accumulates.
- Added a documented storage ownership model for UI bootstrap values, durable app records, learning records, IndexedDB migrations, P2P authority, and future server-backed storage.

### Changed
- Reduced response comparison to a 1% default chance and replaced the cramped mobile side-by-side layout with a focused alternative switcher while preserving explicit preference evidence.
- Reworked custom-provider and custom-model setup around reducer-driven forms, provider-scoped API keys, Inkling defaults, non-blocking model discovery, and clear same-origin proxy documentation.
- Made the Keating mascot part of loading and voice states, reduced chat text to 11px on narrow screens, restored mobile transcript gutters, and made the ask, quiz, and settings surfaces more space-efficient.
- Made structured tool visualization the default, improved deeply nested JSON wrapping, and consolidated the shared fill-in-the-blank template parser used by ask and quiz renderers.
- Unified Usage and Benchmark under the application navigation, paper-and-ink theme, shared learning-insights header, responsive metrics, and mobile-safe filters.
- Moved coordinated provider, model, question, and quiz state toward reducers and used transitions for non-urgent visualizer and navigation updates.

### Fixed
- Fixed custom providers being rejected when their `/models` endpoint is missing or incompatible; providers can now be saved and models added manually after an advisory discovery warning.
- Fixed missing API-key entry and reuse for custom models and providers, including Thinking Machines Inkling-compatible Anthropic Messages endpoints.
- Fixed duplicate range and number controls for response comparison settings.
- Fixed IndexedDB upgrade/version-change behavior, migration metadata, blocked-upgrade reporting, and inconsistent backend capability declarations.
- Fixed nested tool-call text overflowing or becoming unreadable and fixed visualizer mode opening in the less useful raw view.
- Fixed narrow-screen chat content touching the viewport edges and comparison alternatives becoming effectively unusable on mobile.

## [2.2.0] - 2026-07-10

### Added
- Added evidence-led browser learner profiles: quizzes, flashcard reviews, structured diagnostics, message-level feedback, and tutor-supported misconceptions now contribute to cautious topic-level mastery, retention, confidence, strengths, weaknesses, and reported challenges.
- Added automatic and model-assisted diagnostic grading. Keyed matching checks are scored immediately; free-text checks remain pending until the tutor records a correct, partial, or incorrect verdict.
- Added browser local-execution routes and project-file access hardening for the agent runtime, plus per-model benchmark outcomes and richer reward/export attribution.
- Added a two-turn automatic session-title trigger so AI titles are based on an actual learner exchange rather than the opening prompt alone.

### Changed
- Reworked real-learner benchmark and evolution inputs around performance-shaped evidence, while preserving learner comments and the exact generated response they refer to.
- Refined browser teaching interactions across flashcards, quizzes, question forms, session feedback, and Hyperframes playback controls.
- Updated the web OAuth/provider path: the prior Gemini CLI OAuth isolation is included in this release, keeping Gemini-specific credentials and flows distinct from the standard Google provider path.

### Fixed
- Fixed assistant-message feedback attribution: feedback now persists the referenced response, message timestamp, and session context instead of assigning the latest session topic as if it were message-level evidence.
- Fixed OpenAI Codex OAuth callback/token wiring, agent-runtime configuration, and browser project-file/local-execution safeguards.
- Fixed Hyperframes bridge handling so interactive playback controls remain reliable through iframe boundaries.

## [2.0.0] - 2026-07-02

### Added
- Added the Electron desktop app workspace with typed P2P IPC, a sandboxed preload bridge, persisted per-user swarm secrets, and a Hyperbee/Corestore-backed storage adapter.
- Added `@keating/p2p-core` for shared Hypercore/Hyperswarm storage, cloud seeder support, P2P RPC types, and desktop storage integration.
- Added the public download, privacy, and terms pages, plus sitemap entries for the new public routes.
- Added the session browser replacement surfaces and model preference hooks that move session/model management out of the older dialog/sidebar split.
- Added stale-build recovery for lazy route chunks so deployed users can reload cleanly when a new web bundle replaces old chunks.

### Changed
- Bumped Keating to `2.0.0` for the desktop/P2P release line.
- Reworked settings, provider, speech, and UI preference surfaces around shared local-setting hooks.
- Moved more retro visual styling into shared CSS so the app, landing, settings, and public pages read as one product surface.
- Updated the desktop build so it builds `@keating/p2p-core` before compiling Electron main/preload code.

### Fixed
- Fixed `@keating/p2p-core` package exports so Electron/Node resolve runnable JavaScript from `dist/` instead of TypeScript source.
- Fixed Bun test startup for `@keating/p2p-core` by removing eager `sodium-native` loading from `deriveTopic` and deferring native Hyperbee loading until storage opens.
- Fixed the speech settings subscription path through the shared Keating setting hook.

## [1.4.1] - 2026-06-30

### Added
- Added a real `devenv.nix` workflow with `bun`, `just`, optional `bumpy`, a `bump-version` helper, and repo-local git hooks for version checks plus root/web test gates.
- Added **model-judged open-ended quiz grading**: short-answer, transfer, and single-blank fill-in questions now render as "pending review" with the reference answer and a labeled, non-authoritative heuristic hint, are excluded from the auto-graded tally, and are graded by meaning through a new `grade_quiz` tool whose per-question verdicts flow back into the result card via `QuizGradesContext`.
- Added **fine-tune dataset import** for the CLI and web app (ChatML, Alpaca, and JSONL) backed by a dependency-free shared `shared/finetune-parse.ts`, plus related export improvements and tests.
- Added `||spoiler||` click-to-reveal masks in markdown, leaving fenced code literal.
- Added a Mermaid rendering regression test that covers uppercase and parameterized mermaid fences.

### Changed
- Documented the recent provider-auth, voice-default, and provider-aware web-search hardening work in the public update surfaces instead of leaving it implicit in the git history.
- Mermaid code fences in chat and shared markdown now render as diagrams instead of remaining as plain code blocks.
- Mermaid fence extraction now accepts parameterized and uppercase fences such as ` ```Mermaid title="..." `.

### Fixed
- Fixed the changelog compare links so `[Unreleased]` now tracks from `v1.4.0`, and restored links for the `1.4.0` and `1.3.0` release lines.
- Fixed OAuth provider sign-in.
- Fixed the quiz "Review" remediation button so system-initiated remediation sends are queued and flushed when the agent goes idle instead of being silently dropped mid-stream.
- Fixed production PostHog initialization by passing `VITE_POSTHOG_*` build-time variables through the web Docker build.
- Fixed the production `/ingest` analytics proxy by adding Nitro proxy rules that mirror the Vite development proxy.
- Fixed Mermaid diagrams disappearing after SVG validation by falling back to a lenient HTML parse for Mermaid SVG output that is safe but not strict XML.
- Kept SVG sanitization active for Mermaid output while preserving safe diagrams: unsafe elements, event handlers, JavaScript URLs, and unsafe CSS are still removed.

## [1.4.0] - 2026-06-20

### Added
- Added the **Dio provider**: an in-browser hosted-model option behind a feature flag, with recovery-email sign-in, an OAuth success page, and atomic event locking on the provider server (`web/src/dio-provider/server.ts`, `DioSuccess`, `OAuthCallback`).
- Added **flashcards and reward exports** to the web app.
- Overhauled the **Providers & Models settings tab** and the provider-models catalogue (`ProvidersModelsTab.tsx`, `provider-models.ts`) with expanded model coverage and tests.
- Added syntax-highlighted code blocks in chat via a new `CodeHighlighter` component wired into `MarkdownBlock`.
- Integrated **PostHog product analytics**: events routed through a Vite/Nitro `/ingest` reverse proxy with exception capture, plus custom captures across the landing page, chat, quiz, and agent hooks.
- Added the animated **Keating intro video** pipeline (`video/keating-intro`, `render-keating-intro.mjs`, `stitch-web-frames.mjs`) and refreshed VHS tapes, with new `web-landing`, `web-paper`, and `web-tutorial` demo clips.

### Changed
- **Relicensed the project from MIT to MPL-2.0** (`LICENSE`, `package.json`, footer link).
- Polished the chat experience: `AssistantChatPanel`, the API-key prompt dialog, and quiz rendering.
- Raised the PWA precache limit to 20 MB to accommodate the larger bundle.

### Fixed
- Added missing `react-markdown` and `react-syntax-highlighter` dependencies.

## [1.3.0] - 2026-06-10

### Added
- Added an interactive 3D CRT hero on the landing page (WebGL via three.js) featuring the Keating mascot, a phosphor screen that boots a live terminal sequence, and a branded "K" launch key that opens a session. Falls back to the 2D terminal demo when WebGL is unavailable.
- Added the brand lockup and "K" mark to the hero monitor bezel, matching the retro brand CRT.
- Added in-browser sandbox/NodePod runtime building blocks: snapshot database, portable session data, sandbox export, and a transpile path (`nodepod-snapshot-db.ts`, `portable-data.ts`, `sandbox-export.ts`, `lix-sandbox.ts`, `hero-tui.ts`).
- Added expanded usage analytics: a dedicated chart-data pipeline and topic grouping (`usage-chart-data.ts`, `usage-topic-groups.ts`) with new tests.
- Added Storybook stories for `ChatIntro`, `MarkdownBlock`, `JsonCrackBlock`, `QuizResultCard`, `SettingRow`, and `Toggle`.
- Added portable data export/import and a browser-download helper, with `session-date` utilities and coverage tests.
- Added `keating version` CLI command and `/version` Pi extension command to report the current version.
- Added `scripts/sync-version.ts` to keep all version strings in sync with the root `package.json`.
- Added `just check-version` (read-only CI check) and `just sync-version` (auto-fix) tasks.
- Added `just plan <topic>` and `just verify <topic>` tasks for artifact generation.

### Changed
- Reworked the chat transcript: Keating replies now render on a theme-aware retro panel — a readable cream panel with dark ink in light mode, a phosphor CRT with scanlines in dark mode — and the conversation column is wider for better line lengths.
- Shipped a broad retro UI and mobile-polish pass across the landing page, navigation, footer, session cards, session sidebar, session manager, and settings, including shared settings components (`SettingRow`, `Toggle`) and reworked copy buttons.
- Overhauled the usage page and charts and expanded the browser storage layer with portable snapshots and import/export.
- Reworked NodePod boot-file generation and runtime so the browser sandbox bundle stays aligned with the checked-in generator.
- Bumped version to 1.3.0 across root, web, and browser-agent-runtime packages.
- Replaced hardcoded version constants in `src/cli/main.ts` and `src/pi/hyperteacher-extension.ts` with a shared `src/core/version.ts` that reads from `package.json`.
- Updated `bin/keating.js` to read its version dynamically from `package.json`.
- Updated all documentation (`README.md`, `docs/TUTORIAL.md`, VHS tapes, `Blog.tsx`) to use `just` and `keating` commands instead of `mise`.
- Removed all references to `mise` from the README and task runner docs.

## [1.2.0] - 2026-06-09

### Added
- Added observable self-evolution transaction artifacts: baseline and after snapshots, structured JSON reports, Mermaid transaction diagrams, trace entries, and improvement archive export coverage.
- Added a self-evolution health panel to the web usage charts so humans can inspect recent improvement loops, verdicts, score deltas, policy signatures, and rollback state.
- Added timed quiz sessions with start/in-progress/completed timing, countdown support for time-limited questions, per-question elapsed time, and richer quiz result cards.
- Added structured tool argument/result visualization in chat for easier debugging of agent tool calls.
- Added branch-aware session forking with fork-point truncation, original-session navigation, and focused tests for fork metadata behavior.

### Changed
- Prompt evolution now refuses to apply regressive winners and reports when the best generated candidate was intentionally not applied.
- Auto-improve now records clearer before/after policy and prompt state and rolls back policy and prompt artifacts when a run regresses.
- Browser persistent-storage requests now use the native storage API directly and avoid noisy denied-permission warnings when the browser refuses persistence.
- Quiz result cards and related light-mode surfaces use stronger foreground contrast.
- Fine-tune export scripts now live as real template files under `src/core/templates/finetune/`, and the browser operational protocol lives in Markdown instead of a large embedded string.
- Version synchronization now updates CLI/bin version surfaces along with web, extension, and package metadata.
- The NodePod boot-file generation task now points at the checked-in Bun TypeScript generator.

### Fixed
- Fixed NodePod boot-file generation so the generated bundle no longer embeds its own previous output.
- Fixed release-blocking web type errors in active-quiz extraction and quiz result event details.
- Fixed the web sandbox test import to use `bun:test` instead of `vitest`.
- Fixed the CLI help banner and package shim so `keating --version` reports the current release instead of falling through to shell startup.

## [1.1.0] - 2026-06-03

### Added
- Added OpenAI image-model support to the `generate_image` browser tool, with model, size, quality, mode, and diagram-kind controls plus browser-local SVG fallback.
- Added richer local image-generation fallbacks for learning diagrams, including anatomy and comparison layouts suitable for antibody/minibinder lessons.
- Added interactive quiz taking inside lesson-plan artifacts. Lesson plans now expose `Lesson` and `Quiz` modes, generate multiple-choice/multi-select/transfer checks from the saved plan, and can redo quizzes with more focus on missed sections.
- Added provider filtering to the model chooser and compatibility entries for MiniMax M3 in MiniMax provider lists.
- Added a Vite development proxy for `/api/agent-runtime/remote/**`, matching the Nitro remote-runtime route used by production builds.

### Changed
- Centralized real-learner benchmark scoring, deterministic synthetic teaching simulation, outcome thresholds, and real/synthetic blending in a shared browser-safe benchmark helper.
- Improved blog and tutorial navigation with search/filtering, version-oriented update browsing, topic navigation, hover affordances, and mobile-safe control layouts.
- Improved artifact browsing by removing redundant side-panel headings and moving close controls into the search row.
- Improved chat copy affordances for assistant text, code blocks, reasoning, tool arguments, tool output, and generated image payloads.
- Reasoning blocks now parse `<think>` / `<thinking>` tags, deduplicate repeated reasoning, and auto-collapse after a response completes.
- Updated Keating packages to Pi `0.78.0` line packages where available.

### Fixed
- Fixed adaptive quiz scoring so skipped fallback questions are excluded from raw score, weighted score, denominator, percentage display, submission payloads, and persisted quiz stats.
- Fixed benchmark blending so real and synthetic coefficients stay non-negative and sum to one as real learner data grows.
- Fixed browser benchmark traces so real learner outcome counts and synthetic fallback state are persisted and reflected in benchmark artifacts.
- Fixed chat send failures that could hide or fail to persist a user message when the provider threw before streaming began.
- Fixed rendering of generated image/question/goal tags so tag-heavy messages no longer appear blank, misplaced, or duplicated.
- Fixed raw model thinking tags leaking into assistant messages.
- Fixed duplicate question text/header rendering and added collapsible question UI.
- Fixed animation artifacts that previously displayed storyboard text without playable visual motion.
- Removed redundant Keating and Features nav links.

## [1.0.0] - 2026-06-02

### Added
- Added explicit web agent serving modes: `keating web --browser-only-agent`, `keating web --remote`, and `keating web --cloud`.
- Added `/api/agent-runtime/config` so the browser can discover whether it is running in browser-only, remote, or Keating Cloud mode.
- Added `/api/agent-runtime/remote/**` as the controlled proxy path for remote-only work in remote and cloud modes; browser-only mode intentionally returns a fallback error instead of silently executing on a server.
- Added `agent_runtime` and `remote_execute` browser tools so the agent can inspect capabilities and hand off work that cannot run locally.
- Added `packages/browser-agent-runtime/`, a shared local-first sandbox runtime package with memory sandboxes, capability routing, transactional snapshots, Daytona-shaped compatibility, a NodePod adapter seam, and an RPC relay protocol.
- Added roadmap documentation for PDS/AT Protocol storage and educator tooling in `docs/plans/storage-atproto-educator-tools.md`.

### Changed
- Bumped Keating to the 1.0.0 major release line.
- Made browser-only execution the documented free-tier default. Browser-compatible work stays on the learner's device, while native binaries, durable compute, public inbound networking, server-side secrets, unrestricted host filesystem access, and microVM isolation require remote or cloud mode.
- Reframed the self-modifying-agent architecture around a shared runtime boundary so CLI, browser, NodePod, Daytona, microsandbox, and Keating Cloud can converge on one capability model.
- Updated README and architecture docs to describe the new serving contract and remote/cloud fallback behavior.

### Notes
- The remote microVM provisioner is not yet implemented. The v1 release establishes the mode/config/proxy/tooling contract that Daytona, NodePod, microsandbox, or another backend can implement behind `/api/agent-runtime/remote/execute`.

## [0.3.13] - 2026-05-28

### Added
- Added a `keating edit` CLI command that applies a single search/replace edit to any source file under the project, with stdin (JSON payload) and interactive (`---` separator) input modes plus an optional `--backup-dir` for pre-edit snapshots.
- Added `keating improve accept <id>` and `keating improve reject <id>` subcommands that resolve a pending self-improvement proposal using the snapshots and baseline score stored in the improvement archive.
- Added an `auto-improve --force` flag that bypasses the new 30-minute cooldown when re-running the full self-improvement loop intentionally.
- Added MAP-Elites grid persistence: each focus topic now reads and writes a JSON grid under `.keating/outputs/evolution/`, so successive runs build on prior cells instead of resetting.
- Added new mutable source targets for the self-improver — `src/core/mutation.ts`, `src/core/map-elites.ts`, and `src/core/prompt-evolution.ts` — so the system can iterate on its own evolution machinery.
- Added a resizable session sidebar in the web chat with a draggable column-resize handle that persists its width to `localStorage` between sessions.
- Added a year-by-year activity heatmap on the Usage page with a year selector, replacing the previous fixed 12-week window.

### Changed
- `auto-improve` now snapshots the previous teaching policy before the run and rolls it back automatically when the loop verdict is REGRESSED, so a bad run cannot corrupt the active policy.
- The Ax/GEPA optimizer now benchmarks every candidate on its Pareto front instead of returning a placeholder baseline, and tags each evolution run with the optimizer it actually used (`gepa` or `mapElites_fallback`) plus the fallback reason when applicable.
- Prompt evolution now resumes from the prior `*.evolved.md` artifact when available, so successive `evolve-prompt` calls accumulate improvements rather than restarting from the base prompt.
- `bench` now derives benchmark weights from the learner's recorded thumbs-up / confused / thumbs-down feedback, so reported scores reflect real session signals instead of a fixed default profile.
- Web `auto_improve` tool is now gated to one run per chat session and exposes an explicit `force` parameter, mirroring the new CLI cooldown.
- Web policy loading now actually parses the stored policy markdown (JSON block or `field: value` pairs) instead of always falling back to `DEFAULT_POLICY`; `clampPolicy` rounds `exerciseCount` and caps it at 5.
- Web `DEFAULT_POLICY` rebalanced toward more analogies, Socratic dialogue, retrieval practice, and diagrams to match the latest evolved policies.
- Web prompt evolution lookups now use a real IndexedDB `promptName` index rather than the generic topic index, fixing stale prompt suggestions when a topic and prompt share a name.
- The web chat now merges consecutive assistant messages into a single bubble for cleaner transcripts, and user message bubbles were restyled from amber to green for stronger learner/assistant contrast.
- The desktop sidebar collapse toggle was removed in favor of the new drag-resize handle; the mobile drawer toggle is unchanged.

### Fixed
- `improveReject` no longer requires the caller to supply snapshots — it now restores them from the improvement archive automatically when omitted.
- MAP-Elites candidates now record their actual parent policy name (was always `null`) and persist the grid to disk on every run so cell descriptors survive restarts.
- Fixed missing `mkdir -p` when saving a MAP-Elites grid into a fresh project that has no `evolution` directory yet.
- Fixed a typo in the v0.3.11 blog title ("For k Trees" → "Fork Trees").

## [0.3.12] - 2026-05-26

### Added
- Added portable web session sharing with server-backed short links, compressed snapshot links, and local-only short links.
- Added Nitro share storage endpoints for publishing and loading shared chat sessions.
- Added UI settings for share-link mode and app-wide font family selection.
- Added an OpenCode Entire plugin hook file for session and turn lifecycle tracking.

### Changed
- Shared sessions now preserve model and thinking-level metadata when copied or forked.
- Shared-session loading now falls back between embedded URL snapshots, local cache, and server storage.

## [0.3.11] - 2026-05-22

### Added
- Added a persistent large-screen sessions sidebar to the chat view with search, load, fork, rename-entry access, and nested fork navigation.
- Forked chat sessions now preserve parent metadata and appear as an explorable session tree in the sidebar and session manager.
- Added a user profile image setting for web chat avatars.
- Added a web animation renderer setting with Manim-web as the default and Hyperframes as an optional renderer for generated animation artifacts.

### Changed
- Forking a session now has a visible transition so the session split is easier to track.
- Assistant messages now use the Keating logo instead of the generic robot icon, and message sizing/alignment was tightened across desktop and mobile views.
- Usage session rows now prioritize readable session text with date, turn count, and token metadata anchored at the bottom.
- Keating web now uses the logo image as the favicon and Apple touch icon.

### Fixed
- Fixed mobile overflow in the chat composer, suggested prompts, session rows, and deepest-dive usage sections.
- Fixed the mobile settings dialog close button sizing so it uses the header height more naturally.
- Fixed the settings icon visibility on small chat screens.
- Removed the redundant generate-title action from the chat header.

## [0.3.10] - 2026-05-22

### Added
- Added a Google Search grounding setting for Gemini/Google web chat requests.
- URL-heavy user prompts now suggest enabling Google grounding when it is available.

## [0.3.9] - 2026-05-21

### Added
- Web chat now streams the in-progress assistant message directly from `agent.state.streamingMessage`, so the response appears token by token instead of waiting for the final assistant message to commit.
- Live reasoning blocks now surface during model thinking when the provider emits `thinking_*` stream events, using the existing collapsible "Reasoning" UI in the chat transcript.

### Changed
- While a request is still waiting on its first streamed token, the chat thread shows rotating prefill status lines instead of a blank assistant bubble.

## [0.3.8] - 2026-05-19

### Added
- Web chat composer now supports attachments through a paperclip button, including multiple local files before send.
- Image attachments are sent to vision-capable models as image input, while readable text/code/data files are converted into local text attachment blocks.
- Composer attachment chips show selected files and provide inline remove controls before sending.

### Fixed
- Sending images with a text-only model now produces a visible chat error that explains the model cannot read images and suggests switching to a vision-capable model such as Gemini Flash/Pro or GPT-4o.
- User transcript rendering now shows attached images inline and summarizes text file attachments without dumping full file contents back into the message bubble.

## [0.3.7] - 2026-05-17

### Added
- Chat header now exposes a "Generate title with model" sparkle button (and a matching mobile-menu entry) that asks the active model to rename the current session and persists the result to storage.
- New "Speech & Voice" tab in Settings with a provider abstraction. Built-in providers: Gemini Live (existing, refactored), OpenAI TTS (`gpt-4o-mini-tts`, `tts-1`, `tts-1-hd`), OpenAI Realtime (WebRTC duplex, preview), and Supertonic-3 (local ONNX, experimental — sessions load, synthesis pipeline pending). Users can also add OpenAI-compatible custom TTS endpoints inline.
- Microphone toggle for duplex speech providers (consumed by OpenAI Realtime when active).
- Usage page gained five charts: topic-mix donut, feedback-signal donut, hand-rolled SVG curriculum-timeline Gantt, 12-week activity heatmap, and an "Open checklists / weak spots" coming-up panel. Powered by `recharts` for pie charts and hand-rolled SVG elsewhere.
- Suggested-prompts strip auto-appends new suggestions when the scroll-right button is pressed at the end of the list, until the underlying pool is exhausted.

### Changed
- Chat-page header icons (new session, history, settings, share, usage, speech, artifacts) now show together at sm/md/lg sizes instead of disappearing at md; the hamburger collapses to xs only, and its dropdown gained the previously missing "New session" / "Session history" entries.
- Settings dialog widened to `max-w-5xl`, sidebar widened on md/lg, and the heavy "Providers & Models" tab gained a sticky chip-style sub-section navigator (Cloud / Visibility / My Models / Custom Providers) with scroll-to-section jumps.
- The speech section moved out of "Providers & Models" into the dedicated "Speech & Voice" tab.

### Fixed
- Several Settings sections and chat-header icons were previously unreachable at the md breakpoint because the mobile menu disappeared before all icons fit inline; both issues are addressed by the new header layout and the Settings sub-navigator.

## [0.3.6] - 2026-05-16

### Added
- Added an Ink-powered `keating setup` flow for interactive provider, model, thinking, and runtime onboarding, plus `keating setup --yes` for non-interactive default configuration.
- `keating --list-models` now passes through to the Pi runtime, and `keating --list-model` is accepted as a compatibility alias.

### Changed
- Renamed the npm package from `@interleavelove/keating` to `keating`.
- The default shell provider is now `google` with `gemini-3.1-pro-preview`.

### Fixed
- Existing configs that still name the removed `google-gemini-cli` provider are normalized to `google` when Keating reads them.
- Shell launch now checks provider credentials before starting Pi, falls back from Google to configured OpenAI or Anthropic credentials, and reports recovery commands when no provider is configured.
- Common CLI errors such as missing command input, missing runtime, and missing build artifacts now include concrete recovery commands.

### Fixed
- Dotenv startup tips are now suppressed unless `KEATING_DEBUG=1` or `DEBUG=1` is set.
- Curl and npm installs now verify that the CLI launcher, compiled Pi extension, and embedded agent runtime are present before publishing release artifacts.
- Release and npm packages no longer include local `bin/.keating` state or `bin/keating.config.json`.
- Runtime discovery now checks Keating's bundled `@mariozechner/pi-coding-agent` dependency and reports actionable setup guidance when no AI runtime is available.

### TODO
- Move rendered VHS tapes (`docs/assets/*.mp4`, `web/public/tapes/*.mp4`) out of git history and into git-lfs (or an external CDN). They were committed inline in 0.3.0 to keep the blog working immediately; ~1.7MB today, will grow.

## [0.3.5] - 2026-05-12

### Fixed
- Standalone `curl | bash` installer now works correctly. The release tarball was archived without its top-level `keating-VERSION-OS-ARCH/` directory, so the wrapper script pointed at a nonexistent path. The release workflow now stages files inside the versioned directory before archiving.
- The install wrapper script at `~/.local/bin/keating` now uses `exec node ...` to invoke `bin/keating.js` instead of trying to `exec` a standalone binary that does not exist in the tarball.
- Added `require_command node` to the install script so the installer fails early with a clear message if Node.js is not available on the system.

## [0.3.4] - 2026-05-10

### Added
- Chat panel now renders GitHub-flavored markdown tables via `remark-gfm`.
- LaTeX math expressions are typeset with KaTeX using `remark-math` and `rehype-katex` plugins. Inline `$...$` and block `$$...$$` delimiters are supported.

## [0.3.3] - 2026-05-09

### Added
- Interactive quiz UI renders live forms inside chat with multiple-choice, fill-in-the-blank, true/false, and open-ended question types.
- Animation storyboards render as navigable scene cards with duration, visual descriptions, audio cues, and transitions.
- Version sync script (`scripts/sync-version.mjs`) enforces the root `package.json` version across the web package, CLI extension, and hardcoded web strings.

### Fixed
- Dark mode contrast fixed across landing, tutorial, blog, paper, and footer pages by replacing hardcoded hex colors with theme-aware Tailwind classes.
- Chat viewport overflow fixed by switching `.chat-page-panel` from `display: block` to `display: flex; flex-direction: column; height: 100%`.

## [0.3.2] - 2026-05-09

### Added
- Per-message fork and feedback actions (thumbs up, thumbs down, fork from message).
- Artifact chips in assistant messages that open the artifact browser directly.

### Changed
- Chat UI migrated from Lit to `@assistant-ui/react` for better streaming and composer primitives.
- Mobile responsiveness improved with adaptive toolbar buttons, touch-friendly targets, and responsive message bubbles.
- CLI theme refreshed to match the web retro-green terminal palette.

### Fixed
- React error #310 crash (hook-count mismatch under StrictMode double-render) fixed by removing StrictMode and memoizing the adapter object.

## [0.3.1] - 2026-05-08

### Added
- Added an Artifacts button to the chat header and a new artifact browser overlay for browsing Keating plans, maps, animations, benchmarks, and evolution outputs from the web app.
- Added a rename-capable session manager dialog with load, rename, and delete actions for saved chat sessions.

### Changed
- The web chat now prompts once for persistent browser storage, automatically resumes the most recent saved session, and records session-end events when starting a new session or switching sessions.
- Added typed schemas for optional and required parameters across the web tool surface, including `feedback.signal`, `prompt_eval.prompt`, and `keating_voice` speech fields.
- Updated the site blog with the v0.3.1 release notes, the full 19-tool web schema table, and the `createSimpleTool` to `createTool` fix.

### Fixed
- Web model tool registration now exposes all 19 Keating tools with proper JSON Schema parameter definitions instead of empty `properties: {}` schemas.
- Replaced the browser-side `createSimpleTool` helper with `createTool` registrations so model calls can supply the expected tool arguments for planning, mapping, animation, verification, benchmarking, feedback, state inspection, prompt evaluation, timelines, due work, and voice output.
- Custom provider model discovery now uses Keating's same-origin backend proxy instead of making cross-origin browser requests to local or remote provider endpoints such as Ollama's `/api/tags`.
- Anthropic-compatible and non-standard custom chat providers now route through the same backend proxy path, avoiding browser CORS failures from direct provider requests.
- The Nitro chat proxy now handles model-discovery GET requests as well as chat POST requests.

## [0.3.0] - 2026-04-30

### Added
- **Pedagogical Engines**: Library-level scaffolding for `flashcards` (spaced-repetition decks with mnemonics), `quiz` (multi-level workbooks with answer keys), `mastery` (longitudinal progress tracking), and `projects` (multi-stage assignments with milestones, deliverables, and rubrics).
- **Command Spec Registry**: New `core/commands.ts` defines a single source of truth for CLI/shell command surfaces, enabling consistent help output across CLI and web.
- **Terminal & Theme Modules**: Extracted `core/terminal.ts` and `core/theme.ts` so palette, ASCII headers, and console section helpers are reusable across CLI, shell, and benchmarking output.
- **VHS Workflow Tapes**: Added `intro.tape`, `learning-flow.tape`, `improve-flow.tape`, and `feedback-flow.tape` to record demonstrable end-to-end workflows.
- **ChatIntro Polish**: Web boot screen now renders the KEATING logo with a vertical emerald gradient and CRT-style glow.

### Changed
- **CLI ASCII Logo**: Replaced the misaligned block-character logo with the clean ANSI Shadow font, aligning the CLI brand with the web UI.
- **Browser Tools / Storage / Core**: Significant expansion of `web/src/keating/{browser-tools,core,storage}.ts` with broader tool surfaces and persistence improvements.
- **Hyperteacher Extension**: Updated extension wiring (`src/pi/hyperteacher-extension.ts`) and runtime to expose the new pedagogical engines through the Pi agent.
- **Project Scaffold**: `core/project.ts` and `core/paths.ts` reorganized to support the new artifact types.

## [0.2.0] - 2026-04-16

### Added
- **Ax Optimization Framework**: Integrated multi-objective policy and prompt learning (GEPA/ACE) using `@ax-llm/ax`.
- **MAP-Elites Archive**: Implementation of MAP-Elites for diverse policy discovery and quality-diversity search.
- **Engagement Policies**: Temporal awareness and engagement optimization for teaching actions.
- **Improved Benchmarking**: Enhanced metric reporting, simulation robustness, and better handling of edge cases.
- **Retro Aesthetic Polish**: Finalized pixel-art identity, VT323 typography, and emerald green theme across all pages.

### Changed
- Completed rebranding of "Feynman" assets and paths to "Keating".
- Migrated core backend interactions to use Nitro proxies for robust CORS handling in production.
- Refactored chat interface to handle streaming and error states more gracefully.

## [0.1.4] - 2025-04-10

### Fixed
- CLI now works when installed globally via npm/bun - paths are resolved relative to package installation directory instead of current working directory
- Model selector properly syncs with dynamic provider discovery
- Agent state updates persist correctly across boot sequence
- Mise task names use hyphens instead of colons for compatibility
- Mise web tasks use `cd` instead of `--cwd` flag

### Changed
- Web app converted to React with Keating browser tools integration
- Model selector rewritten with dynamic provider discovery
- **Migrated to Nitro + Vite** for a high-performance, runtime-agnostic server engine.

### Added
- `web:build` and `web:preview` tasks for production builds

## [0.1.3] - 2025-04-05

### Added
- Synthetic provider support for custom model endpoints
- PWA support for offline-capable web app
- Browser WebGPU model with tutorial and blog pages
- Landing page with hero, features, and chat modal
- Install tabs (npm/bun/pnpm/curl/agent) with copy buttons
- Retro redesign: grungy paper + CRT terminal aesthetic

### Fixed
- Chat panel text disappearing issue
- Model loading animation
- Mobile navigation with hamburger menu
- Railway deploy configuration (SERVER_HOST=0.0.0.0)
- Bun server for Railway deploy

### Changed
- Simplified workflows: Railway handles deploy, CI just verifies build

## [0.1.2] - 2025-04-01

### Added
- Initial public release
- Pi-powered hyperteacher shell
- Lesson plan generation (`keating plan <topic>`)
- Mermaid concept maps (`keating map <topic>`)
- Manim-web animation bundles (`keating animate <topic>`)
- Verification checklists (`keating verify <topic>`)
- Teaching benchmark suite (`keating bench`)
- Policy evolution (`keating evolve`)
- Self-improvement proposals (`keating improve`)
- Doctor command for runtime diagnostics (`keating doctor`)

## [0.1.1] - 2025-03-28

### Added
- Web UI with model selector
- Browser WebGPU model support
- Tutorial and documentation pages

## [0.1.0] - 2025-03-25

### Added
- Initial release
- Core hyperteacher functionality
- Pi agent integration
- Teaching policy system

[Unreleased]: https://github.com/Diogenesoftoronto/keating/compare/v4.0.3...HEAD
[4.0.3]: https://github.com/Diogenesoftoronto/keating/compare/v4.0.2...v4.0.3
[4.0.2]: https://github.com/Diogenesoftoronto/keating/compare/v4.0.1...v4.0.2
[4.0.1]: https://github.com/Diogenesoftoronto/keating/compare/v4.0.0...v4.0.1
[3.11.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.10.2...v3.11.0
[3.10.2]: https://github.com/Diogenesoftoronto/keating/compare/v3.10.1...v3.10.2
[3.10.1]: https://github.com/Diogenesoftoronto/keating/compare/v3.10.0...v3.10.1
[3.10.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.9.0...v3.10.0
[3.9.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.8.1...v3.9.0
[3.8.1]: https://github.com/Diogenesoftoronto/keating/compare/v3.8.0...v3.8.1
[3.8.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.7.0...v3.8.0
[3.7.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.6.1...v3.7.0
[3.5.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.4.1...v3.5.0
[3.4.1]: https://github.com/Diogenesoftoronto/keating/compare/v3.4.0...v3.4.1
[3.4.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.3.0...v3.4.0
[3.3.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.2.0...v3.3.0
[3.2.0]: https://github.com/Diogenesoftoronto/keating/compare/v3.1.1...v3.2.0
[3.1.1]: https://github.com/Diogenesoftoronto/keating/compare/v3.0.0...v3.1.1
[3.0.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.10.0...v3.0.0
[2.10.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.9.0...v2.10.0
[2.9.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.8.0...v2.9.0
[2.8.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.7.0...v2.8.0
[2.7.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.4.1...v2.5.0
[2.4.1]: https://github.com/Diogenesoftoronto/keating/compare/v2.4.0...v2.4.1
[2.4.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.3.1...v2.4.0
[2.2.0]: https://github.com/Diogenesoftoronto/keating/compare/v2.0.0...v2.2.0
[2.0.0]: https://github.com/Diogenesoftoronto/keating/compare/v1.4.1...v2.0.0
[1.4.1]: https://github.com/Diogenesoftoronto/keating/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/Diogenesoftoronto/keating/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Diogenesoftoronto/keating/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Diogenesoftoronto/keating/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Diogenesoftoronto/keating/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.13...v1.0.0
[0.3.13]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.12...v0.3.13
[0.3.12]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.11...v0.3.12
[0.3.11]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.10...v0.3.11
[0.3.10]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.9...v0.3.10
[0.3.9]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.8...v0.3.9
[0.3.8]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.7...v0.3.8
[0.3.7]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/Diogenesoftoronto/keating/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Diogenesoftoronto/keating/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Diogenesoftoronto/keating/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/Diogenesoftoronto/keating/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Diogenesoftoronto/keating/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Diogenesoftoronto/keating/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Diogenesoftoronto/keating/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Diogenesoftoronto/keating/releases/tag/v0.1.0
