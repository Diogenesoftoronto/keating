/** What a learner sends before the chat behind the composer has opened. */
import { expect, test } from "bun:test";
import { createReactMountHarness } from "./helpers/react-mount";
import { useEarlySends } from "../components/chat/useEarlySends";

type Chat = { context: { isStreaming: boolean } };

test("messages sent while the chat is still opening arrive in order, one after the reply to the other", async () => {
  const arrived: string[] = [];
  let send!: (message: string) => Promise<void>;
  const deliver = async (message: string) => { arrived.push(message); };
  function Composer({ chat, running = false }: { chat: Chat | null; running?: boolean }) {
    send = useEarlySends(chat, running, deliver);
    return null;
  }
  const harness = createReactMountHarness();
  await harness.render(<Composer chat={null} />);
  await send("Why is the sky blue?");
  await send("And at night?");
  expect(arrived).toEqual([]);

  // The chat opens while it still finishes an earlier reply.
  const chat: Chat = { context: { isStreaming: true } };
  await harness.render(<Composer chat={chat} running />);
  expect(arrived).toEqual([]);
  chat.context.isStreaming = false;
  await harness.render(<Composer chat={chat} />);
  expect(arrived).toEqual(["Why is the sky blue?"]);
  await harness.render(<Composer chat={chat} running />);
  await harness.render(<Composer chat={chat} />);
  expect(arrived).toEqual(["Why is the sky blue?", "And at night?"]);
  await send("Thanks");
  expect(arrived).toHaveLength(3);
  await harness.unmount();
});
