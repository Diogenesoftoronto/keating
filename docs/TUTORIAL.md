# Tutorial: your first hour with Keating

In this hour you install Keating, connect a model, learn one thing by answering questions about it, take a quiz, and see how it comes back. Everything happens in a terminal. After that there are two shorter parts: [learn from a repository](#learn-from-a-repository) and [read a paper](#read-a-paper).

Would you rather not use a terminal? Open [chat.keating.help](https://chat.keating.help). It is the same kind of tutor in your browser, with nothing to install.

## 1. Install it

You need [Node.js](https://nodejs.org) 22.19 or later, and [Bun](https://bun.sh) for the terminal app. Then:

```bash
npm install -g keating
keating version
```

`pnpm add -g keating` and `bun add -g keating` work too. On macOS and Linux there is also an installer. It brings its own Bun, but not the web app that `keating web` serves:

```bash
curl -fsSL https://raw.githubusercontent.com/Diogenesoftoronto/keating/main/scripts/install/install.sh | bash
```

The conversation runs on an agent called Pi, which comes with Keating. If you already have `pi`, Keating uses yours.

To run Keating from its source instead:

```bash
git clone https://github.com/Diogenesoftoronto/keating.git
cd keating
bun install
bun x tsc -p tsconfig.json && bun scripts/copy-core-templates.ts
node ./bin/keating.js version
```

From here on, type `node /path/to/keating/bin/keating.js` wherever you read `keating`.

## 2. Make a place for it

Keating keeps what you learn in the folder you start it from. Make one for learning:

```bash
mkdir learning
cd learning
```

Your conversations, your record and the keys you save are in `.keating/` in that folder. If you ever start Keating inside a Git repository, add `.keating/` to its `.gitignore` first, so that you do not publish them.

## 3. Connect a model

Keating needs a language model to talk with you. Use one of these ways.

**Sign in.** This opens your browser and connects a model hosted by Not Organic, on your account there. The sign-in lasts five minutes. Run it again when it has run out.

```bash
keating login
```

**Use a key.** If you have an account with a model provider, make a key there and put it in a file named `.env` in your learning folder:

```bash
echo "GEMINI_API_KEY=your-key" > .env
```

| Provider | Variable | Where to get a key |
| --- | --- | --- |
| Google | `GEMINI_API_KEY` | <https://aistudio.google.com/app/apikey> |
| OpenAI | `OPENAI_API_KEY` | <https://platform.openai.com/api-keys> |
| Anthropic | `ANTHROPIC_API_KEY` | <https://console.anthropic.com/> |
| OpenRouter, which has free models | `OPENROUTER_API_KEY` | <https://openrouter.ai/keys> |

You can also leave this for the next step: the terminal app asks for a provider when it has none. Never paste a key into a message to the tutor. [Credentials](configuration.md#credentials) has the other providers, and which one is used when there are several.

## 4. Ask

```bash
keating tui
```

The first time, a short tour shows the keys. After it comes the home screen, with questions to start from and a line to write in. Ask something you really want to know, and say what you think already:

> I think ice floats because it is lighter than water. But why is it lighter?

Press Enter to send it. A few keys are enough for now:

| Key | What it does |
| --- | --- |
| Enter | Sends what you wrote |
| `Ctrl+J` | Starts a new line |
| `Ctrl+X` | Stops an answer |
| `Ctrl+P` | Finds any command |
| `:m` | Chooses another model |
| `Ctrl+C` | Leaves. The conversation is saved. |

If no model is connected, the list of providers opens and your question waits for you.

## 5. Answer

Keating asks back. That is the point of it, so answer before you ask for the explanation:

- **Guess.** A wrong guess shows where to begin.
- **Use your own words**, or an example of your own. If you repeat the tutor's words, it asks you to say it differently.
- **Say "I don't know"** when you don't, and say which word or step lost you. `/feedback confused` records that an explanation did not help.

You can also ask for a certain kind of lesson:

```text
/learn why ice floats        a whole lesson, starting from what you know
/diagnose why ice floats     what you need to know first
/bridge why ice floats       the same idea in another field
```

A model can be wrong with great confidence. When something matters, ask where it comes from, and look it up.

## 6. Take a quiz

When you think you have it, type:

```text
/quiz why ice floats
```

The questions come one at a time. Some ask you to recall, others to use the idea in a new place. Answer without scrolling up. Esc puts the quiz aside and keeps your answers, and `Ctrl+U` goes on with it. When you hand it in, you see what was right and which questions to look at again. Ask about those.

You can ask for flash cards on whatever you missed. You see the front, then the answer, and then you say how well you knew it.

A quiz shows what you could do today. Whether it stays is what the next step is for.

## 7. Come back

Press `Ctrl+C` to leave. Tomorrow, start it in the same folder:

```bash
cd learning
keating tui
```

The home screen now offers the conversation you left, and whatever is due. Type `/review` to go through it. With every card you say how well you knew it, and see when it will come back. If no card is due but it has been a while since you answered anything on a topic, it offers to make cards for it.

You can also look without opening the app:

```bash
keating due              # topics to go over again
keating timeline         # every topic, and when you last met it
keating learner-state    # what Keating has recorded about you
```

If two people share a computer, give each a record of their own: `keating tui --profile=ada`. See [learner profiles](learner-profiles.md).

## Learn from a repository

Keating can teach you how a program is built, from its own code. This needs no model and costs nothing. Go to a project you want to understand, and take the tour:

```bash
cd some-project
keating codebase tour .
```

It walks through the parts in the order in which to read them, and names the file and the lines at every stop. The tour with all the code goes into `.keating/outputs/codebases/`.

It works for a project that is not on your computer, too. Give its address on GitHub, [Tangled](https://tangled.org) or [Radicle](https://radicle.xyz):

```bash
keating codebase tour sindresorhus/ky
```

Then find out what you understood:

1. **Take the quiz.** `keating codebase quiz .` writes twenty questions to `quiz.md`, with the answers at the end. Lines of the code settle every one of them.
2. **Ask why.** `keating codebase why src/order.ts:isLarge` tells why a function is there and why it changed, in the words of whoever wrote it. It reads them from the history of the project you are in. Use a file and a name of your own.
3. **Read a change.** `keating codebase diff . HEAD` explains the last commit and asks you about it. Without `HEAD` it takes what you have not committed yet.
4. **Take the course.** `keating codebase course .` puts it all together: lessons, exercises, and checkpoints that say what you should be able to do by then.
5. **Hear its story.** `keating codebase story .` tells who makes the project, why it is the way it is, and where it is going, in the words of the people who were there.

To learn it step by step, open `keating tui` in the project and press Ctrl+G. The page shows the parts of the project, its story and a course. Your answers are marked there, and questions come back when they are due. Type a question on any of its pages, and the tutor gets the lines you are looking at.

You can also send a file along with a question:

```text
@src/order.ts What would break if this returned a string?
```

In the browser, [chat.keating.help/code](https://chat.keating.help/code/) does the same for a public repository. It checks your answers and asks again later. Address it like this: <https://chat.keating.help/code/sindresorhus/ky>.

[Learn a codebase](codebase-learning.md) is the full guide. All options are in the [agent reference](agent-reference.md#learn-a-repository).

## Read a paper

Papers are read in the browser. The command line has no command for them.

Open [chat.keating.help/papers](https://chat.keating.help/papers/) and paste the address of a paper: from arXiv, PubMed Central, bioRxiv or medRxiv, a DOI, or the address of a PDF. You can also choose a PDF from your computer. It is not uploaded. Or go straight to one, for example "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models":

<https://chat.keating.help/papers/arxiv/2201.11903>

No paper in mind? Under the field where you paste an address, "Papers worth learning from" lists some that are free to read and share, grouped by the question they help to answer. The first group is "How do people learn, and how do we know?"

1. **Guess first.** Before you read, write down what you expect them to have found. The page keeps it for later.
2. **Read, and stop when you are lost.** Select a sentence and choose "I'm lost", "Say it in my words" or "Ask". The tutor sits beside the paper. It needs a model, as in [step 3](#3-connect-a-model). Reading does not.
3. **Answer at the end of a section.** Words of the paper settle each question, and you see them once you have answered. The papers on that list have questions written for them. For any other paper the questions come from how it is built: they show whether you read with attention, not whether you understood. Under each question, Keating says how it was made.
4. **Say it back.** Under "Check yourself", write in three sentences what they asked, what they did and what they found. Then ask Keating to compare that with the paper, and look at your guess again.

Your notes and answers stay in your browser, and the page asks again when a question is due.

## If something does not work

| What you see | What to do |
| --- | --- |
| `keating requires Node.js 22.19.0 or later` | Install a newer [Node.js](https://nodejs.org). |
| `keating tui requires Bun` | Install [Bun](https://bun.sh). `keating shell` works without it, in a plainer form. |
| "model unavailable" at the top right | Type `/login` and connect a provider. |
| `No credentials found for "openai"` | Keating used another provider that you have connected. To make that one the default, run `keating setup`. |
| Something else | `keating doctor` prints the settings in use. |

## Where to go next

- [The terminal app](sacred-tui.md): its page, its lists and all its keys.
- [Configuration](configuration.md): settings, credentials and your name.
- [Commands](agent-reference.md#commands): lesson plans, maps, animations, films about code, and the rest.
- [Memory and evolution](memory-and-evolution.md): what Keating remembers about you, and how it tries to teach better.
