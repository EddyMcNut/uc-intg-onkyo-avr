import { testAvrContexts } from "./helpers/contexts.js";
import net from "node:net";
import { describe, expect, it } from "vitest";
import EiscpDriver from "../src/eiscp.js";
import { createEiscpPacket } from "../src/eiscp-packet.js";
import { testConfigStore } from "./helpers/configStore.js";

async function startServer(onConnection: (socket: net.Socket) => void): Promise<{ server: net.Server; port: number }> {
  const server = net.createServer(onConnection);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
  return { server, port: address.port };
}

async function closeServer(server: net.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("EiscpDriver TCP lifecycle", () => {
  it("emits close when the AVR socket is closed", async () => {
    let peer: net.Socket | undefined;
    const { server, port } = await startServer((socket) => {
      peer = socket;
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const closed = new Promise<void>((resolve) => driver.once("close", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    peer?.destroy();
    await closed;

    expect(driver.connected).toBe(false);
    await closeServer(server);
  });

  it("destroys an active socket when disconnect is called", async () => {
    const { server, port } = await startServer(() => {});
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const closed = new Promise<void>((resolve) => driver.once("close", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    driver.disconnect();
    await closed;

    expect(driver.connected).toBe(false);
    await closeServer(server);
  });

  it("parses a frame split across TCP data events", async () => {
    const frame = createEiscpPacket("PWR01");
    const { server, port } = await startServer((socket) => {
      socket.write(frame.subarray(0, 7));
      setImmediate(() => socket.write(frame.subarray(7)));
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const update = new Promise<{ command?: string; argument?: unknown }>((resolve) => driver.once("data", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    await expect(update).resolves.toMatchObject({ command: "system-power", argument: "on" });

    driver.disconnect();
    await closeServer(server);
  });

  it("decodes UTF-8 text, also when a frame is split inside a character", async () => {
    const frame = createEiscpPacket("NLSU0-RTÉ Radio 1 87.8 (US News)");
    const split = frame.indexOf(0xc3) + 1; // between the two bytes of "É"
    const { server, port } = await startServer((socket) => {
      socket.write(frame.subarray(0, split));
      setImmediate(() => socket.write(frame.subarray(split)));
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const update = new Promise<unknown>((resolve) => driver.once("data", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    const text = JSON.stringify(await update);
    expect(text).toContain("RTÉ Radio 1");
    expect(text).not.toContain("RTC");

    driver.disconnect();
    await closeServer(server);
  });

  it("drops a list page that the AVR answers after a navigation", async () => {
    const pageFor = (seq: string, title: string) =>
      createEiscpPacket(
        `NLAX${seq}S000<?xml version="1.0" encoding="utf-8"?><response status="ok"><items offset="0" totalitems="1" ><item iconid="29" title="${title}" selectable="1" /></items></response>`
      );
    const { server, port } = await startServer((socket) => {
      let pending: string | undefined;
      socket.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        const late = /NLAL(\w{4})/.exec(text);
        if (late && !pending) pending = late[1]; // hold the first page back
        if (/NLAI/.test(text) && pending) {
          socket.write(pageFor(pending, "Ovnimoon")); // answered after the select: late
          pending = undefined;
        }
        const fresh = /NLAL(\w{4})0500/.exec(text);
        if (fresh) socket.write(pageFor(fresh[1], "01 - Waterloo"));
      });
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const seen: string[] = [];
    driver.on("data", (d: unknown) => seen.push(JSON.stringify(d)));

    await driver.connect();
    await driver.waitForConnect(1000);
    await driver.raw("NLAL00430401680014");
    await driver.raw("NLAI010004----");
    await driver.raw("NLAL00440500000014");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(seen.some((d) => d.includes("Waterloo"))).toBe(true);
    expect(seen.some((d) => d.includes("Ovnimoon"))).toBe(false);
    driver.disconnect();
    await closeServer(server);
  });

  // The select can wait in the send queue (~50 ms) while the page arrives; queued after the page request, it still
  // makes that page stale.
  it("drops a list page that arrives while the navigation waits in the send queue", async () => {
    const { server, port } = await startServer((socket) => {
      socket.on("data", (data: Buffer) => {
        const seq = /NLAL(\w{4})/.exec(data.toString("utf8"))?.[1];
        if (seq)
          setTimeout(
            () =>
              socket.write(
                createEiscpPacket(
                  `NLAX${seq}S000<?xml version="1.0" encoding="utf-8"?><response status="ok"><items offset="0" totalitems="1" ><item iconid="29" title="T.I." selectable="1" /></items></response>`
                )
              ),
            20
          );
      });
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const seen: string[] = [];
    driver.on("data", (d: unknown) => seen.push(JSON.stringify(d)));

    await driver.connect();
    await driver.waitForConnect(1000);
    const page = driver.raw("NLAL01180405F00014"); // written now; answered 20 ms later
    const select = driver.raw("NLAI01001D----"); // queued now; written after the send pacing (100 ms)
    await Promise.all([page, select]);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(seen.some((d) => d.includes("T.I."))).toBe(false);
    driver.disconnect();
    await closeServer(server);
  });

  it("shares one socket when connect is called concurrently", async () => {
    let connectionCount = 0;
    let accepted!: () => void;
    const acceptedPromise = new Promise<void>((resolve) => (accepted = resolve));
    const { server, port } = await startServer(() => {
      connectionCount++;
      accepted();
    });
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);

    await Promise.all([driver.connect(), driver.connect(), driver.connect()]);
    await driver.waitForConnect(1000);
    await acceptedPromise;

    expect(connectionCount).toBe(1);
    driver.disconnect();
    await closeServer(server);
  });

  it("closes the connection when the AVR answers neither a command nor the power query that follows", async () => {
    // An AVR that lost mains power or network: the TCP connection still looks open, but nothing comes back.
    const received: string[] = [];
    const { server, port } = await startServer((socket) => socket.on("data", (data) => received.push(data.toString("latin1"))));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, replyTimeoutMs: 100 }, testAvrContexts, testConfigStore);
    const lost = new Promise<void>((resolve) => driver.once("connectionLost", resolve));
    await driver.connect();
    await driver.waitForConnect(1000);

    await driver.raw("MVLUP");
    await lost;

    expect(driver.connected).toBe(false);
    expect(received.join("")).toMatch(/MVLUP[\s\S]*PWRQSTN/);
    await closeServer(server);
  });

  it("keeps the connection when only the power query is answered (a command without a reply of its own)", async () => {
    const { server, port } = await startServer((socket) =>
      socket.on("data", (data) => {
        if (data.toString("latin1").includes("PWRQSTN")) socket.write(createEiscpPacket("PWR00"));
      })
    );
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, replyTimeoutMs: 100 }, testAvrContexts, testConfigStore);
    let lost = false;
    driver.on("connectionLost", () => (lost = true));
    await driver.connect();
    await driver.waitForConnect(1000);

    await driver.raw("OSDUP");
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(lost).toBe(false);
    expect(driver.connected).toBe(true);
    driver.disconnect();
    await closeServer(server);
  });

  it("sends no power query after a command the AVR answers", async () => {
    const received: string[] = [];
    const { server, port } = await startServer((socket) =>
      socket.on("data", (data) => {
        received.push(data.toString("latin1"));
        socket.write(createEiscpPacket("PWR01"));
      })
    );
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, replyTimeoutMs: 100 }, testAvrContexts, testConfigStore);
    await driver.connect();
    await driver.waitForConnect(1000);

    await driver.raw("PWR01");
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(received.join("")).not.toContain("PWRQSTN");
    expect(driver.connected).toBe(true);
    driver.disconnect();
    await closeServer(server);
  });

  it("sends nothing at all while idle, also when the AVR stays silent", async () => {
    const received: string[] = [];
    const { server, port } = await startServer((socket) => socket.on("data", (data) => received.push(data.toString("latin1"))));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, replyTimeoutMs: 50 }, testAvrContexts, testConfigStore);
    await driver.connect();
    await driver.waitForConnect(1000);

    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(received.join("").length).toBe(0);
    expect(driver.connected).toBe(true);
    driver.disconnect();
    await closeServer(server);
  });

  it("sends the last value of a slider drag: newer absolute volumes replace the one waiting in the send queue", async () => {
    const received: string[] = [];
    const { server, port } = await startServer((socket) => socket.on("data", (data) => received.push(data.toString("latin1"))));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, sendDelay: 100 }, testAvrContexts, testConfigStore);
    await driver.connect();
    await driver.waitForConnect(1000);

    // Values arrive as separate events, faster than the send pacing (100 ms).
    const sends: Promise<void>[] = [];
    for (const value of ["MVL20", "MVL28", "MVL30", "MVL3C"]) {
      sends.push(driver.rawLatest(value));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await Promise.all(sends);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const volumes = received.join("").match(/MVL[0-9A-F]{2}/g);
    expect(volumes).toEqual(["MVL20", "MVL3C"]); // the first goes out at once, the last one wins over the ones in between
    driver.disconnect();
    await closeServer(server);
  });

  it("accepts a volume step without waiting for the pause after it, and drops steps within that pause", async () => {
    const received: string[] = [];
    const { server, port } = await startServer((socket) => socket.on("data", (data) => received.push(data.toString("latin1"))));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port, sendDelay: 300 }, testAvrContexts, testConfigStore);
    await driver.connect();
    await driver.waitForConnect(1000);

    const startedAt = Date.now();
    expect(await driver.rawIfAvailable("MVLUP1")).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(150);
    expect(await driver.rawIfAvailable("MVLUP1")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(await driver.rawIfAvailable("MVLUP1")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(received.join("").match(/MVLUP1/g)).toHaveLength(2);
    driver.disconnect();
    await closeServer(server);
  });

  it("skips a header that claims an impossible frame size and still reads the frame after it", async () => {
    const bogus = Buffer.alloc(16);
    bogus.write("ISCP", 0, "ascii");
    bogus.writeUInt32BE(16, 4);
    bogus.writeUInt32BE(0x7fffffff, 8); // ~2 GB: waiting for it would only grow the buffer
    const { server, port } = await startServer((socket) => socket.write(Buffer.concat([bogus, createEiscpPacket("PWR01")])));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const update = new Promise<{ command?: string; argument?: unknown }>((resolve) => driver.once("data", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);

    await expect(update).resolves.toMatchObject({ command: "system-power", argument: "on" });
    driver.disconnect();
    await closeServer(server);
  });

  // From standby a TX-RZ50 reported power on 0.2–4.2 s after PWR01 and ended its start-up with its NET status (NDS).
  it("tracks the AVR's start-up: from a power-on in standby until NDS, even with a quick power report", async () => {
    let peer: net.Socket | undefined;
    const { server, port } = await startServer((socket) => {
      peer = socket;
      socket.write(createEiscpPacket("PWR00")); // the answer to the power query after connecting
      socket.write(createEiscpPacket("NDSE-x")); // the answer to the NET status query after connecting
      socket.on("data", (data) => {
        if (data.includes("PWR01")) setTimeout(() => socket.write(createEiscpPacket("PWR01")), 200);
      });
    });
    const driver = new EiscpDriver({ model: "TX-RZ50 startup", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const { netStartup } = testAvrContexts.get("TX-RZ50 startup 127.0.0.1");
    await driver.connect();
    await driver.waitForConnect(1000);
    await new Promise((resolve) => setTimeout(resolve, 100));

    await driver.raw("PWR01");
    expect(netStartup.isStarting()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(netStartup.isStarting()).toBe(true); // power on reported after 0.2 s: still starting up

    peer?.write(createEiscpPacket("NDSE-x"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(netStartup.isStarting()).toBe(false);

    // Already on: a power-on does not wait.
    await driver.raw("PWR01");
    expect(netStartup.isStarting()).toBe(false);

    driver.disconnect();
    await closeServer(server);
  });
});
