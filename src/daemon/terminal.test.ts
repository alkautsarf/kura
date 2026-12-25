import { afterEach, beforeEach, expect, test } from "bun:test";
import { ask, call, REX_APP, settle, terminal, until } from "../testing/stand-ins.ts";

const CONNECT = { kind: "connect" };
const NOWHERE = { decision: "reject", error: "popup has no terminal to open in: open Rex or attach a tmux session, then try again" };
const program = () => terminal.opened[0]![0]!.split("/").at(-1);
const flag = (name: string) => terminal.opened[0]![terminal.opened[0]!.indexOf(name) + 1];

beforeEach(settle);
afterEach(settle);

async function opened(body: Parameters<typeof ask>[0] = CONNECT) {
  const r = await ask(body);
  await until(() => terminal.opened.length === 1, "a window");
  return r;
}

test("a request opens in Rex, in the session its app shows", async () => {
  const r = await opened();
  expect(program()).toBe("rex");
  expect(flag("-s")).toBe("session:mine");
  const args = JSON.parse(flag("--args")!);
  expect(args).toMatchObject({ client: "client:mac", several: false });
  expect(args.command.slice(-2)).toEqual(["popup", r.id]);
  await until(() => terminal.raised > 0, "the terminal coming to the front");
});

test("with several sessions the app is asked to show the right one", async () => {
  terminal.apps = [{ ...REX_APP, session_ids: ["session:mine", "session:other"] }];
  await opened();
  expect(JSON.parse(flag("--args")!).several).toBe(true);
});

test("tmux is used when Rex opens no window", async () => {
  terminal.rexFull = true;
  const r = await opened();
  expect(program()).toBe("tmux");
  expect(await r.listed()).toBe(true);
});

test("a Rex that opens no window, without tmux, is a no", async () => {
  terminal.rexFull = true;
  terminal.tmux = "";
  expect((await call("/requests", { kind: "connect", chainId: 8453, source: "cli" })).body).toEqual(NOWHERE);
});

test("a Rex app without a window gets the first session", async () => {
  terminal.apps = [{ ...REX_APP, session_ids: undefined }];
  await opened();
  expect(flag("-s")).toBe("session:first");
});

test("a Rex without any session is no place to ask in", async () => {
  terminal.apps = [{ ...REX_APP, session_ids: undefined }];
  terminal.sessions = null;
  await opened();
  expect(program()).toBe("tmux");
});

for (const [name, close] of Object.entries({
  "Rex does not run": () => { terminal.rex = false; },
  "only its server runs": () => { terminal.apps = []; },
  "its app is on another device": () => { terminal.apps = [{ ...REX_APP, info: { platform: "ios" } }, { ...REX_APP, principal: { transport: "tailscale" } }]; },
  "its app just went away": () => { terminal.apps = [{ ...REX_APP, connection_state: "lost" }]; },
})) {
  test(`tmux is used when ${name}`, async () => {
    close();
    await opened();
    expect(program()).toBe("tmux");
    expect(flag("-t")).toBe("=test:");
  });
}

test("the attached tmux session is found, whatever its name", async () => {
  terminal.rex = false;
  terminal.tmux = "0 1 first\n2 two words\n";
  await opened();
  expect(flag("-t")).toBe("=two words:");
});

for (const [name, tmux] of Object.entries({ "no tmux": "", "a tmux nobody looks at": "0 away\n" })) {
  test(`without Rex and with ${name} the answer says why`, async () => {
    terminal.rex = false;
    terminal.tmux = tmux;
    expect((await call("/requests", { kind: "connect", chainId: 8453, source: "cli" })).body).toEqual(NOWHERE);
    expect(terminal).toMatchObject({ opened: [], raised: 0 });
    // The next one is asked again.
    terminal.rex = true;
    await opened();
  });
}

test("a window closed without a decision is a no", async () => {
  const r = await opened();
  terminal.popups[0]!.close();
  expect(await r.answer).toEqual({ decision: "reject", error: "popup exited without decision (code 0)" });
});

test("nothing a page sends is in the command that opens the window", async () => {
  const evil = "$(touch /tmp/x)'\"`;]]";
  for (const rex of [true, false]) {
    terminal.rex = rex;
    await opened({ kind: "personal_sign", payload: { params: [evil, evil], title: evil, wallet: evil } });
    const cmd = terminal.opened[0]!.join("\n");
    for (const word of ["touch", "dapp.example"]) expect(cmd).not.toContain(word);
    await settle();
  }
});
