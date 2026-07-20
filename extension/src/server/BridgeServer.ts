/**
 * WebSocket bridge server — ADR-0001 (lives in the extension, no
 * separate CLI daemon), ADR-0002 (loopback-only transport), ADR-0009
 * (port probing, hello/hello_ack handshake, one session at a time).
 *
 * This class owns the socket and the handshake. It hands out a
 * `BridgeSession` once a plugin connects successfully; PullOrchestrator
 * (and, in Phase 4, a push counterpart) drive the actual request/batch
 * traffic over that session. BridgeServer itself knows nothing about
 * pull or push semantics.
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

export class BridgeServer {
  private wss: WebSocketServer | undefined;
  private boundPort: number | undefined;
  private activeSocket: WebSocket | undefined;
  private activeSession: BridgeSession | undefined;
  private readonly sessionListeners = new Set<SessionListener>();

  constructor(
    private readonly getProjectName: () => string | undefined,
    private readonly log: LogFn,
  ) {}

  get port(): number | undefined {
    return this.boundPort;
  }

  get session(): BridgeSession | undefined {
    return this.activeSession;
  }

  onSessionChange(listener: SessionListener): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  private notifySessionChange(): void {
    for (const listener of this.sessionListeners) {
      listener(this.activeSession);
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
    this.closeActiveSocket("server stopped");
    try {
      this.wss?.close();
    } catch {
      // ignore
    }
    this.wss = undefined;
    this.boundPort = undefined;
  }

  private closeActiveSocket(reason: string): void {
    if (this.activeSocket) {
      try {
        this.activeSocket.close();
      } catch {
        // ignore
      }
    }
    this.activeSocket = undefined;
    if (this.activeSession) {
      this.activeSession = undefined;
      this.notifySessionChange();
      this.log(`session ended: ${reason}`);
    }
  }

  private handleConnection(socket: WebSocket): void {
    // One session at a time — ADR-0009.
    if (this.activeSocket) {
      this.log("rejecting connection: a session is already active");
      this.sendRaw(socket, this.errorMessage("SESSION_ALREADY_ACTIVE", "a session is already active"));
      socket.close();
      return;
    }

    let handshakeDone = false;
    const handshakeTimer = setTimeout(() => {
      if (!handshakeDone) {
        this.log("handshake timed out (no hello within HANDSHAKE_TIMEOUT_MS)");
        socket.close();
      }
    }, HANDSHAKE_TIMEOUT_MS);

    const messageHandlers = new Set<MessageHandler>();

    socket.on("message", (raw) => {
      let parsed: FerMessage;
      try {
        parsed = JSON.parse(raw.toString()) as FerMessage;
      } catch {
        this.log("dropped unparseable message");
        return;
      }

      if (!handshakeDone) {
        if (!isMessageOfType(parsed, "hello")) {
          this.log(`ignoring pre-handshake message of type ${String((parsed as { type?: unknown }).type)}`);
          return;
        }
        this.handleHello(parsed, socket, messageHandlers, () => {
          handshakeDone = true;
          clearTimeout(handshakeTimer);
        });
        return;
      }

      // Post-handshake: every message must carry the current session token — ADR-0009/protocol-spec.
      const token = (parsed as { sessionToken?: unknown }).sessionToken;
      if (token !== this.activeSession?.sessionToken) {
        this.sendRaw(
          socket,
          this.errorMessage("AUTH_INVALID_TOKEN", "sessionToken missing or invalid", this.activeSession?.sessionToken),
        );
        return;
      }

      for (const handler of messageHandlers) {
        handler(parsed);
      }
    });

    socket.on("close", () => {
      clearTimeout(handshakeTimer);
      if (this.activeSocket === socket) {
        this.closeActiveSocket("socket closed");
      }
    });

    socket.on("error", (err) => {
      this.log(`socket error: ${String(err)}`);
    });
  }

  private handleHello(
    hello: HelloMessage,
    socket: WebSocket,
    messageHandlers: Set<MessageHandler>,
    markHandshakeDone: () => void,
  ): void {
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

    const expectedProjectName = this.getProjectName();
    if (!expectedProjectName) {
      this.sendRaw(
        socket,
        this.errorMessage(
          "PROJECT_NAME_MISMATCH",
          "no .fer/config.json in this workspace — run 'FER: Init' first",
        ),
      );
      socket.close();
      return;
    }
    if (hello.projectName !== expectedProjectName) {
      this.sendRaw(
        socket,
        this.errorMessage("PROJECT_NAME_MISMATCH", "projectName does not match .fer/config.json"),
      );
      socket.close();
      return;
    }

    markHandshakeDone();

    // 32 random bytes, hex-encoded, memory-only — ADR-0009.
    const sessionToken = crypto.randomBytes(32).toString("hex");
    this.activeSocket = socket;

    const session: BridgeSession = {
      sessionToken,
      projectName: expectedProjectName,
      send: (message) => this.sendRaw(socket, message),
      onMessage: (handler) => {
        messageHandlers.add(handler);
        return () => messageHandlers.delete(handler);
      },
      close: () => socket.close(),
    };
    this.activeSession = session;

    this.sendRaw(socket, {
      type: "hello_ack",
      protocolVersion: PROTOCOL_VERSION,
      sessionToken,
      projectName: expectedProjectName,
    });
    this.log(`session established: project=${expectedProjectName} pluginVersion=${hello.pluginVersion}`);
    this.notifySessionChange();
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
