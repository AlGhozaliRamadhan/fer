/**
 * WebSocket bridge server — ADR-0001 (lives in the extension, no
 * separate CLI daemon), ADR-0002 (loopback-only transport), ADR-0009
 * (port probing, hello/hello_ack handshake, one session at a time),
 * ADR-0015 (relaxed handshake: pending sessions for unknown projects).
 *
 * This class owns the socket and the handshake. It hands out a
 * `BridgeSession` once a plugin connects successfully; PullOrchestrator
 * (and push counterpart) drive the actual request/batch traffic over
 * that session by subscribing via `BridgeSession.onMessage`.
 *
 * On `hello`, three cases (ADR-0015):
 *   1. workspace has .fer/config.json + name matches → accept (fast path)
 *   2. workspace has no config, but the claimed name is in the global
 *      project registry and the open folder is that path → auto-create
 *      .fer/config.json → accept
 *   3. name not recognized (or registered elsewhere) → emit a
 *      `project-pending` event, hold the socket open without `hello_ack`
 *      until the user resolves the project. A pending timeout drops the
 *      socket if the user dismisses.
 */
import { WebSocketServer, WebSocket } from "ws";
import * as crypto from "node:crypto";
import {
  PROTOCOL_VERSION,
  PORT_FALLBACK_RANGE,
  HANDSHAKE_TIMEOUT_MS,
  isMessageOfType,
  type FerMessage,
  type HelloMessage,
  type ErrorMessage,
} from "../protocol/messages";
import type { ErrorCode } from "../protocol/errors";

export type LogFn = (line: string) => void;
export type MessageHandler = (message: FerMessage) => void;

export interface BridgeSession {
  readonly sessionToken: string;
  readonly projectName: string;
  send(message: FerMessage): void;
  /** Registers a handler for messages after handshake. Returns an unsubscribe function. */
  onMessage(handler: MessageHandler): () => void;
  close(): void;
}

export type SessionListener = (session: BridgeSession | undefined) => void;

/**
 * Snapshot emitted on `project-pending` (ADR-0015 / ADR-0016). The
 * handshake is paused; the UI must call `resolvePending()` /
 * `rejectPending()` to complete or drop the connection.
 */
export interface PendingProjectEvent {
  /** The name the plugin sent — human label / fallback key. */
  requestedName: string;
  /** Names already in the global registry (the user can pick one). */
  knownNames: string[];
  /** Published place id when the plugin sent one (ADR-0016). */
  placeId?: number;
  placeName?: string;
  intent?: "connect" | "create";
}

export type PendingProjectListener = (event: PendingProjectEvent) => void;

/** How long we hold a pending-project socket open waiting for UI resolution. */
export const PENDING_TIMEOUT_MS = 60_000;

/**
 * What the plugin claimed in `hello` — name always; place fields optional
 * (ADR-0016).
 */
export interface HandshakeClaim {
  projectName: string;
  placeId?: number;
  placeName?: string;
  intent?: "connect" | "create";
  pluginVersion?: string;
}

/**
 * Pluggable handshake resolver — the extension supplies this so the
 * server stays free of `vscode` imports.
 *
 *   - fast-path      → accept immediately
 *   - register-auto  → caller wrote .fer/config.json at workspacePath; accept
 *   - pending        → fire `project-pending`; wait for resolve/reject
 *   - conflict       → reject with PROJECT_NAME_MISMATCH (active workspace
 *                      already has a *different* project name / place)
 */
export type HandshakeResolution =
  | { kind: "fast-path"; name: string; workspacePath?: string }
  | { kind: "register-auto"; name: string; workspacePath: string }
  | {
      kind: "pending";
      knownNames: string[];
      placeId?: number;
      placeName?: string;
      intent?: "connect" | "create";
    }
  | { kind: "conflict"; name: string };

export type HandshakeResolver = (claim: HandshakeClaim) => Promise<HandshakeResolution>;

interface ActiveSession {
  socket: WebSocket;
  session: BridgeSession;
  messageHandlers: Set<MessageHandler>;
}

/**
 * Parked hello: socket is open, no hello_ack yet. The messageHandlers set
 * must be the *same* object the connection's `message` listener will use
 * after promotion — otherwise resolvePending would accept with a fresh set
 * while the socket still dispatches into the original empty set, and
 * pull/push handlers registered via session.onMessage would never fire.
 */
interface PendingSession {
  socket: WebSocket;
  messageHandlers: Set<MessageHandler>;
  claimedName: string;
  knownNames: string[];
  timer: ReturnType<typeof setTimeout>;
}

export class BridgeServer {
  private wss: WebSocketServer | undefined;
  private boundPort: number | undefined;
  private active: ActiveSession | undefined;
  private pending: PendingSession | undefined;
  private readonly sessionListeners = new Set<SessionListener>();
  private readonly pendingListeners = new Set<PendingProjectListener>();

  constructor(
    private readonly resolveHandshake: HandshakeResolver,
    private readonly log: LogFn,
  ) {}

  get port(): number | undefined {
    return this.boundPort;
  }

  get session(): BridgeSession | undefined {
    return this.active?.session;
  }

  /** True while a hello is parked waiting for UI resolution. */
  get hasPending(): boolean {
    return this.pending !== undefined;
  }

  /** Project name claimed by a parked hello, if any. */
  get pendingProjectName(): string | undefined {
    return this.pending?.claimedName;
  }

  onSessionChange(listener: SessionListener): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  onProjectPending(listener: PendingProjectListener): () => void {
    this.pendingListeners.add(listener);
    return () => this.pendingListeners.delete(listener);
  }

  /**
   * Resolves a pending handshake. The provider has registered the
   * project already if needed; we just need to send the ack over the
   * socket and promote it to an active session.
   */
  resolvePending(name: string): void {
    const parked = this.pending;
    if (parked === undefined) {
      return;
    }
    clearTimeout(parked.timer);
    this.pending = undefined;
    this.acceptHello(parked.socket, name, parked.messageHandlers);
  }

  /**
   * Drops a pending handshake. Sends an `INTERNAL_ERROR` so the plugin
   * has a clean reason, then closes.
   */
  rejectPending(reason: string, claimedName?: string): void {
    const parked = this.pending;
    if (parked === undefined) {
      return;
    }
    clearTimeout(parked.timer);
    this.pending = undefined;
    const claimed = claimedName ?? parked.claimedName;
    const message = claimed ? `${reason} (claimed "${claimed}")` : reason;
    this.sendRaw(parked.socket, this.errorMessage("INTERNAL_ERROR", message));
    try {
      parked.socket.close();
    } catch {
      // ignore
    }
  }

  private notifySessionChange(): void {
    for (const listener of this.sessionListeners) {
      listener(this.active?.session);
    }
  }

  private fireProjectPending(event: PendingProjectEvent): void {
    for (const listener of this.pendingListeners) {
      listener(event);
    }
  }

  /** Binds the first free port in PORT_FALLBACK_RANGE — ADR-0009. Throws if all are taken. */
  async start(): Promise<number> {
    for (const port of PORT_FALLBACK_RANGE) {
      const bound = await this.tryBind(port);
      if (bound) {
        this.boundPort = port;
        return port;
      }
    }
    throw new Error(
      `all ports in range ${PORT_FALLBACK_RANGE[0]}-${PORT_FALLBACK_RANGE[PORT_FALLBACK_RANGE.length - 1]} are in use`,
    );
  }

  private tryBind(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const wss = new WebSocketServer({ host: "127.0.0.1", port });
      const onError = () => {
        wss.removeAllListeners();
        try {
          wss.close();
        } catch {
          // already failed to open — nothing to close
        }
        resolve(false);
      };
      wss.once("error", onError);
      wss.once("listening", () => {
        wss.removeListener("error", onError);
        wss.on("connection", (socket) => this.handleConnection(socket));
        wss.on("error", (err) => this.log(`server error: ${String(err)}`));
        this.wss = wss;
        resolve(true);
      });
    });
  }

  stop(): void {
    if (this.pending) {
      clearTimeout(this.pending.timer);
      try {
        this.pending.socket.close();
      } catch {
        // ignore
      }
      this.pending = undefined;
    }
    if (this.active) {
      try {
        this.active.socket.close();
      } catch {
        // ignore
      }
      this.active = undefined;
      this.notifySessionChange();
    }
    try {
      this.wss?.close();
    } catch {
      // ignore
    }
    this.wss = undefined;
    this.boundPort = undefined;
  }

  private handleConnection(socket: WebSocket): void {
    // One session at a time — ADR-0009 — and only one pending at a time too.
    if (this.active || this.pending) {
      this.log("rejecting connection: a session or pending request is already active");
      this.sendRaw(socket, this.errorMessage("SESSION_ALREADY_ACTIVE", "a session is already active"));
      socket.close();
      return;
    }

    // Shared with acceptHello / pending promotion so onMessage handlers
    // land on the same set the socket dispatcher iterates.
    const messageHandlers = new Set<MessageHandler>();

    const handshakeTimer = setTimeout(() => {
      this.log("handshake timed out (no hello within HANDSHAKE_TIMEOUT_MS)");
      socket.close();
    }, HANDSHAKE_TIMEOUT_MS);

    socket.on("message", (raw) => {
      let parsed: FerMessage;
      try {
        parsed = JSON.parse(raw.toString()) as FerMessage;
      } catch {
        this.log("dropped unparseable message");
        return;
      }

      // Once active, gate every message by the current session token.
      // Dispatch via this.active.messageHandlers (not a stale closure).
      if (this.active && this.active.socket === socket) {
        const token = (parsed as { sessionToken?: unknown }).sessionToken;
        if (token !== this.active.session.sessionToken) {
          this.sendRaw(
            socket,
            this.errorMessage(
              "AUTH_INVALID_TOKEN",
              "sessionToken missing or invalid",
              this.active.session.sessionToken,
            ),
          );
          return;
        }
        for (const handler of this.active.messageHandlers) {
          handler(parsed);
        }
        return;
      }

      // While pending, accept only re-hellos — refresh the UI prompt / timer.
      if (this.pending && this.pending.socket === socket) {
        if (isMessageOfType(parsed, "hello")) {
          this.rearmPending(parsed.projectName);
          this.fireProjectPending({
            requestedName: parsed.projectName,
            knownNames: this.pending.knownNames,
            placeId:
              typeof parsed.placeId === "number" && parsed.placeId > 0
                ? parsed.placeId
                : undefined,
            placeName:
              typeof parsed.placeName === "string" ? parsed.placeName : undefined,
            intent:
              parsed.intent === "create" || parsed.intent === "connect"
                ? parsed.intent
                : undefined,
          });
        }
        return;
      }

      // Pre-handshake: only hello is meaningful.
      if (!isMessageOfType(parsed, "hello")) {
        this.log(
          `ignoring pre-handshake message of type ${String((parsed as { type?: unknown }).type)}`,
        );
        return;
      }

      clearTimeout(handshakeTimer);
      void this.handleHello(parsed, socket, messageHandlers);
    });

    socket.on("close", () => {
      clearTimeout(handshakeTimer);
      if (this.pending && this.pending.socket === socket) {
        clearTimeout(this.pending.timer);
        this.pending = undefined;
        this.log("pending session ended: socket closed");
      }
      if (this.active && this.active.socket === socket) {
        this.closeActiveSocket("socket closed");
      }
    });

    socket.on("error", (err) => {
      this.log(`socket error: ${String(err)}`);
    });
  }

  private rearmPending(claimedName: string): void {
    const parked = this.pending;
    if (!parked) {
      return;
    }
    clearTimeout(parked.timer);
    parked.claimedName = claimedName;
    parked.timer = setTimeout(() => this.onPendingTimeout(parked), PENDING_TIMEOUT_MS);
  }

  private onPendingTimeout(parked: PendingSession): void {
    if (this.pending !== parked) {
      return;
    }
    this.log(`pending project handshake timed out after ${PENDING_TIMEOUT_MS}ms`);
    this.pending = undefined;
    this.sendRaw(
      parked.socket,
      this.errorMessage(
        "INTERNAL_ERROR",
        `no project was bound to "${parked.claimedName}" within ${PENDING_TIMEOUT_MS}ms — connect again`,
      ),
    );
    try {
      parked.socket.close();
    } catch {
      // ignore
    }
  }

  private async handleHello(
    hello: HelloMessage,
    socket: WebSocket,
    messageHandlers: Set<MessageHandler>,
  ): Promise<void> {
    // Socket may have closed while we awaited the resolver.
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    // Another connection may have won the race.
    if (this.active || this.pending) {
      this.sendRaw(socket, this.errorMessage("SESSION_ALREADY_ACTIVE", "a session is already active"));
      socket.close();
      return;
    }

    if (hello.protocolVersion !== PROTOCOL_VERSION) {
      this.sendRaw(
        socket,
        this.errorMessage("PROTOCOL_VERSION_UNSUPPORTED", "unsupported protocol version", undefined, {
          expected: PROTOCOL_VERSION,
          received: hello.protocolVersion,
        }),
      );
      socket.close();
      return;
    }

    const claim: HandshakeClaim = {
      projectName: hello.projectName,
      pluginVersion: hello.pluginVersion,
    };
    if (typeof hello.placeId === "number" && hello.placeId > 0) {
      claim.placeId = hello.placeId;
    }
    if (typeof hello.placeName === "string" && hello.placeName.length > 0) {
      claim.placeName = hello.placeName;
    }
    if (hello.intent === "connect" || hello.intent === "create") {
      claim.intent = hello.intent;
    }

    let resolution: HandshakeResolution;
    try {
      resolution = await this.resolveHandshake(claim);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log(`handshake resolver threw: ${message}`);
      this.sendRaw(socket, this.errorMessage("INTERNAL_ERROR", `resolver failed: ${message}`));
      socket.close();
      return;
    }

    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (this.active || this.pending) {
      this.sendRaw(socket, this.errorMessage("SESSION_ALREADY_ACTIVE", "a session is already active"));
      socket.close();
      return;
    }

    if (resolution.kind === "pending") {
      const timer = setTimeout(() => {
        if (this.pending?.socket === socket) {
          this.onPendingTimeout(this.pending);
        }
      }, PENDING_TIMEOUT_MS);
      this.pending = {
        socket,
        messageHandlers,
        claimedName: hello.projectName,
        knownNames: resolution.knownNames,
        timer,
      };
      const placePart =
        claim.placeId !== undefined ? ` placeId=${claim.placeId}` : "";
      this.log(
        `pending project: claimed="${hello.projectName}"${placePart} pluginVersion=${hello.pluginVersion} intent=${claim.intent ?? "connect"} — awaiting UI`,
      );
      this.fireProjectPending({
        requestedName: hello.projectName,
        knownNames: resolution.knownNames,
        placeId: claim.placeId ?? resolution.placeId,
        placeName: claim.placeName ?? resolution.placeName,
        intent: claim.intent ?? resolution.intent,
      });
      return;
    }

    if (resolution.kind === "conflict") {
      this.sendRaw(
        socket,
        this.errorMessage(
          "PROJECT_NAME_MISMATCH",
          `this workspace's .fer/config.json is "${resolution.name}", but the plugin claimed a different name; bind the plugin to "${resolution.name}" or close this folder first`,
        ),
      );
      socket.close();
      return;
    }

    // fast-path or register-auto: accept.
    this.acceptHello(socket, resolution.name, messageHandlers);
  }

  private acceptHello(socket: WebSocket, name: string, messageHandlers: Set<MessageHandler>): void {
    const sessionToken = crypto.randomBytes(32).toString("hex");
    const session: BridgeSession = {
      sessionToken,
      projectName: name,
      send: (message) => this.sendRaw(socket, message),
      onMessage: (handler) => {
        messageHandlers.add(handler);
        return () => messageHandlers.delete(handler);
      },
      close: () => socket.close(),
    };
    this.active = { socket, session, messageHandlers };

    this.sendRaw(socket, {
      type: "hello_ack",
      protocolVersion: PROTOCOL_VERSION,
      sessionToken,
      projectName: name,
    });
    this.log(`session established: project=${name}`);
    this.notifySessionChange();
  }

  private closeActiveSocket(reason: string): void {
    if (this.active) {
      try {
        this.active.socket.close();
      } catch {
        // ignore
      }
    }
    this.active = undefined;
    this.notifySessionChange();
    this.log(`session ended: ${reason}`);
  }

  private sendRaw(socket: WebSocket, message: FerMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  private errorMessage(
    code: ErrorCode,
    message: string,
    sessionToken?: string,
    details?: Record<string, unknown>,
  ): ErrorMessage {
    const msg: ErrorMessage = { type: "error", protocolVersion: PROTOCOL_VERSION, code, message };
    if (sessionToken !== undefined) {
      msg.sessionToken = sessionToken;
    }
    if (details !== undefined) {
      msg.details = details;
    }
    return msg;
  }
}
