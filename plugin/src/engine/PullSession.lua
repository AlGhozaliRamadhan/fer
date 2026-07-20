--[[
	One pull at a time: walk → batch → send with backpressure (ADR-0010).
]]

local Batcher = require(script.Parent.Batcher)
local Config = require(script.Parent.Parent.core.Config)
local Protocol = require(script.Parent.Parent.core.Protocol)
local Walker = require(script.Parent.Walker)

local PullSession = {}

export type SendFn = (message: { [string]: any }) -> ()
export type LogFn = (line: string) -> ()

export type Session = {
	inProgress: boolean,
	requestId: string?,
	handlePullRequest: (msg: { [string]: any }, sessionToken: string) -> (),
	handlePullBatchAck: (msg: { [string]: any }) -> (),
	abandon: (reason: string) -> (),
}

function PullSession.new(send: SendFn, log: LogFn): Session
	local self = {
		inProgress = false,
		requestId = nil :: string?,
	}

	local batches = {} :: { Batcher.Batch }
	local totalBatches = 0
	local itemCount = 0
	local nextToSend = 1 -- 1-based index into batches
	local unacked: { [number]: boolean } = {} -- batchIndex → true
	local unackedCount = 0
	local sessionToken = ""
	local ackTimeouts: { [number]: thread } = {}

	local function clearTimeouts()
		for idx, th in pairs(ackTimeouts) do
			task.cancel(th)
			ackTimeouts[idx] = nil
		end
	end

	local function reset()
		clearTimeouts()
		self.inProgress = false
		self.requestId = nil
		batches = {}
		totalBatches = 0
		itemCount = 0
		nextToSend = 1
		unacked = {}
		unackedCount = 0
		sessionToken = ""
	end

	local function trySendMore()
		while unackedCount < Config.MAX_INFLIGHT_BATCHES and nextToSend <= #batches do
			local batch = batches[nextToSend]
			nextToSend += 1
			local msg = Protocol.pullBatch(
				sessionToken,
				self.requestId :: string,
				batch.batchIndex,
				totalBatches,
				batch.items
			)
			unacked[batch.batchIndex] = true
			unackedCount += 1
			log(string.format("→ pull_batch %d/%d (%d items)", batch.batchIndex + 1, totalBatches, #batch.items))
			send(msg)

			local batchIndex = batch.batchIndex
			ackTimeouts[batchIndex] = task.delay(Config.BATCH_ACK_TIMEOUT_MS / 1000, function()
				if not self.inProgress or self.requestId == nil then
					return
				end
				if unacked[batchIndex] then
					log(string.format("batch %d ack timeout (%dms)", batchIndex, Config.BATCH_ACK_TIMEOUT_MS))
					send(Protocol.errorMessage(
						"INTERNAL_ERROR",
						string.format("pull_batch_ack timeout for batchIndex %d", batchIndex),
						sessionToken
					))
					reset()
				end
			end)
		end

		if self.inProgress and nextToSend > #batches and unackedCount == 0 then
			log(string.format("→ pull_complete itemCount=%d", itemCount))
			send(Protocol.pullComplete(sessionToken, self.requestId :: string, itemCount))
			reset()
			log("pull finished")
		end
	end

	function self.abandon(reason: string)
		if self.inProgress then
			log("pull abandoned: " .. reason)
		end
		reset()
	end

	function self.handlePullRequest(msg: { [string]: any }, token: string)
		if self.inProgress then
			send(Protocol.errorMessage(
				"PULL_ALREADY_IN_PROGRESS",
				"a pull is already in progress",
				token,
				nil,
				{ requestId = self.requestId }
			))
			return
		end

		local requestId = msg.requestId
		if type(requestId) ~= "string" or requestId == "" then
			send(Protocol.errorMessage("INTERNAL_ERROR", "pull_request missing requestId", token))
			return
		end

		local root = msg.root
		if type(root) ~= "string" or root == "" then
			root = "game"
		end

		self.inProgress = true
		self.requestId = requestId
		sessionToken = token
		log(string.format("pull_request id=%s root=%s", requestId, root))

		local result = Walker.walk(root)
		if not result.ok then
			send(Protocol.errorMessage(
				result.errorCode or "INTERNAL_ERROR",
				result.errorMessage or "walk failed",
				token,
				nil,
				{ root = root }
			))
			reset()
			return
		end

		local items = result.items or {}
		itemCount = #items
		batches = Batcher.partition(items)
		totalBatches = #batches
		nextToSend = 1
		unacked = {}
		unackedCount = 0

		log(string.format("walked %d items → %d batches", itemCount, totalBatches))

		if totalBatches == 0 then
			log("→ pull_complete itemCount=0")
			send(Protocol.pullComplete(token, requestId, 0))
			reset()
			log("pull finished (empty)")
			return
		end

		trySendMore()
	end

	function self.handlePullBatchAck(msg: { [string]: any })
		if not self.inProgress then
			return
		end
		if msg.requestId ~= self.requestId then
			log("ignoring pull_batch_ack for unknown requestId")
			return
		end
		local batchIndex = msg.batchIndex
		if type(batchIndex) ~= "number" then
			return
		end
		if not unacked[batchIndex] then
			log(string.format("stale/duplicate ack for batch %d", batchIndex))
			return
		end
		unacked[batchIndex] = nil
		unackedCount -= 1
		if ackTimeouts[batchIndex] then
			task.cancel(ackTimeouts[batchIndex])
			ackTimeouts[batchIndex] = nil
		end
		log(string.format("← pull_batch_ack %d", batchIndex))
		trySendMore()
	end

	return self
end

return PullSession
