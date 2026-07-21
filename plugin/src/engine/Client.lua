--[[
	Bridge client: port probe, hello handshake, message dispatch (ADR-0009).
	Uses a single WebStreamClient at a time (platform ceiling).
	Hello carries optional placeId / intent (ADR-0016).
]]

local Config = require(script.Parent.Parent.core.Config)
local Permissions = require(script.Parent.Permissions)
local Protocol = require(script.Parent.Parent.core.Protocol)
local PullSession = require(script.Parent.PullSession)
local ProjectSettings = require(script.Parent.ProjectSettings)

local HttpService = game:GetService("HttpService")

local Client = {}

export type LogFn = (line: string) -> ()
export type StatusFn = (connected: boolean, detail: string) -> ()

export type ConnectOpts = {
	intent: string?, -- "connect" | "create"
	placeId: number?,
	placeName: string?,
}

export type ClientApi = {
	connect: (projectName: string, opts: ConnectOpts?) -> (),
	disconnect: () -> (),
	isConnected: () -> boolean,
	getSessionToken: () -> string?,
}

local STOP_PROBE_CODES = {
	PROJECT_NAME_MISMATCH = true,
	PROTOCOL_VERSION_UNSUPPORTED = true,
	SESSION_ALREADY_ACTIVE = true,
}

local function closeClient(ws: any)
	if ws == nil then
		return
	end
	pcall(function()
		if ws.Close then
			ws:Close()
		elseif ws.Destroy then
			ws:Destroy()
		end
	end)
	local conn = (ws :: any)._ferMsgConn
	if conn then
		pcall(function()
			conn:Disconnect()
		end)
	end
end

function Client.new(log: LogFn, onStatus: StatusFn): ClientApi
	local ws: any = nil
	local sessionToken: string? = nil
	local connected = false
	local probing = false
	local lastHandshakeError: string? = nil
	local stopProbe = false
	local pullSession: PullSession.Session

	local function send(message: { [string]: any })
		if ws == nil then
			log("send failed: no socket")
			return
		end
		local ok, err = pcall(function()
			ws:Send(Protocol.encode(message))
		end)
		if not ok then
			log("send error: " .. tostring(err))
		end
	end

	pullSession = PullSession.new(send, log)

	local function clearSession(reason: string)
		pullSession.abandon(reason)
		sessionToken = nil
		connected = false
		onStatus(false, reason)
	end

	local function handleMessage(raw: string)
		local msg, decErr = Protocol.decode(raw)
		if msg == nil then
			log("bad message: " .. tostring(decErr))
			return
		end

		local mtype = msg.type
		if type(mtype) ~= "string" then
			log("message missing type")
			return
		end

		if mtype == "hello_ack" then
			if type(msg.sessionToken) == "string" and msg.sessionToken ~= "" then
				sessionToken = msg.sessionToken
				connected = true
				probing = false
				lastHandshakeError = nil
				log("← hello_ack project=" .. tostring(msg.projectName))
				onStatus(true, "connected")
			end
			return
		end

		if mtype == "error" then
			local code = tostring(msg.code or "INTERNAL_ERROR")
			local message = tostring(msg.message or "")
			log(string.format("← error %s: %s", code, message))
			if not connected then
				lastHandshakeError = code .. ": " .. message
				if STOP_PROBE_CODES[code] then
					stopProbe = true
				end
				return
			end
			if code == "AUTH_INVALID_TOKEN" then
				clearSession(code)
				closeClient(ws)
				ws = nil
			end
			return
		end

		if not connected or sessionToken == nil then
			log("ignoring " .. mtype .. " (not connected)")
			return
		end

		if msg.sessionToken ~= sessionToken then
			send(Protocol.errorMessage(
				"AUTH_INVALID_TOKEN",
				"sessionToken missing or invalid",
				sessionToken
			))
			return
		end

		if mtype == "pull_request" then
			pullSession.handlePullRequest(msg, sessionToken)
		elseif mtype == "pull_batch_ack" then
			pullSession.handlePullBatchAck(msg)
		elseif mtype == "push_request" or mtype == "push_batch" or mtype == "push_complete" then
			send(Protocol.errorMessage(
				"INTERNAL_ERROR",
				"push not implemented in this plugin version",
				sessionToken
			))
		else
			log("unhandled message type: " .. mtype)
		end
	end

	local function openSocket(port: number): (any?, string?)
		local url = string.format("ws://127.0.0.1:%d", port)
		local ok, clientOrErr = pcall(function()
			return HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, {
				Url = url,
			})
		end)
		if not ok then
			return nil, tostring(clientOrErr)
		end
		local client = clientOrErr
		if client == nil then
			return nil, "CreateWebStreamClient returned nil"
		end

		local conn = client.MessageReceived:Connect(function(message)
			if type(message) == "string" then
				handleMessage(message)
			else
				handleMessage(tostring(message))
			end
		end)
		;(client :: any)._ferMsgConn = conn
		return client, nil
	end

	local api = {} :: ClientApi

	function api.connect(name: string, opts: ConnectOpts?)
		if connected then
			log("already connected")
			return
		end
		if probing then
			log("connect already in progress")
			return
		end

		local perm = Permissions.checkHttp()
		if not perm.ok then
			log(perm.message or "HTTP permission missing")
			onStatus(false, perm.code or "PERMISSION_MISSING_HTTP")
			return
		end

		if type(name) ~= "string" or name == "" then
			log("projectName is required")
			onStatus(false, "projectName required")
			return
		end

		local live = ProjectSettings.getLivePlace()
		local placeId = (opts and opts.placeId) or live.placeId
		local placeName = (opts and opts.placeName) or live.placeName
		local intent = "connect"
		if opts and (opts.intent == "create" or opts.intent == "connect") then
			intent = opts.intent
		end

		probing = true
		stopProbe = false
		lastHandshakeError = nil
		local lastErr = "could not connect"

		for _, port in ipairs(Config.PORT_FALLBACK_RANGE) do
			if not probing or stopProbe then
				break
			end
			log(string.format("probing port %d …", port))
			onStatus(false, "probing " .. tostring(port))

			closeClient(ws)
			ws = nil
			sessionToken = nil
			connected = false
			lastHandshakeError = nil

			local client, openErr = openSocket(port)
			if client == nil then
				lastErr = openErr or "open failed"
				log(string.format("port %d open failed: %s", port, lastErr))
			else
				ws = client
				task.wait(0.05)
				local hello = Protocol.hello(name, {
					placeId = if type(placeId) == "number" and placeId > 0 then placeId else nil,
					placeName = placeName,
					intent = intent,
				})
				local sendOk, sendErr = pcall(function()
					ws:Send(Protocol.encode(hello))
				end)
				if not sendOk then
					lastErr = tostring(sendErr)
					log(string.format("port %d hello send failed: %s", port, lastErr))
					closeClient(ws)
					ws = nil
				else
					local placePart = ""
					if type(placeId) == "number" and placeId > 0 then
						placePart = string.format(" placeId=%d", placeId)
					end
					log(string.format("→ hello on %d project=%s%s intent=%s", port, name, placePart, intent))
					local deadline = os.clock() + (Config.HANDSHAKE_TIMEOUT_MS / 1000)
					while os.clock() < deadline and probing and not connected and not stopProbe do
						task.wait(0.05)
					end

					if connected and sessionToken ~= nil then
						probing = false
						ProjectSettings.setProjectName(name)
						if type(placeId) == "number" and placeId > 0 then
							ProjectSettings.setPlaceId(placeId)
						end
						log(string.format("connected on port %d", port))
						onStatus(true, "connected :" .. tostring(port))
						return
					end

					if lastHandshakeError then
						lastErr = lastHandshakeError
					else
						lastErr = string.format("no hello_ack on port %d", port)
					end
					log(lastErr)
					closeClient(ws)
					ws = nil
					sessionToken = nil
					connected = false

					if stopProbe then
						break
					end
				end
			end
		end

		probing = false
		closeClient(ws)
		ws = nil
		clearSession(lastErr)
		log("connect failed: " .. lastErr)
	end

	function api.disconnect()
		probing = false
		stopProbe = true
		pullSession.abandon("disconnect")
		closeClient(ws)
		ws = nil
		sessionToken = nil
		connected = false
		onStatus(false, "disconnected")
		log("disconnected")
	end

	function api.isConnected(): boolean
		return connected and sessionToken ~= nil
	end

	function api.getSessionToken(): string?
		return sessionToken
	end

	return api
end

return Client
