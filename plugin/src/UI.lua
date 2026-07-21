--[[
	FER DockWidget — project hub (ADR-0016).

	GitHub-like UX (create / open / connect), not real GitHub:
	  - Place card (name + PlaceId)
	  - Project name (human label)
	  - New project  → hello intent=create
	  - Open / Connect → hello intent=connect
	  - Disconnect
]]

local ProjectSettings = require(script.Parent.engine.ProjectSettings)
local Permissions = require(script.Parent.engine.Permissions)

local UI = {}

export type UIHandles = {
	setStatus: (connected: boolean, detail: string) -> (),
	log: (line: string) -> (),
	getProjectName: () -> string,
}

function UI.create(plugin: Plugin, client: any): UIHandles
	local toolbar = plugin:CreateToolbar("FER")
	local toggleButton = toolbar:CreateButton(
		"FER",
		"Open FER project hub",
		"" -- no icon for v1
	)
	toggleButton.ClickableWhenViewportHidden = true

	local widgetInfo = DockWidgetPluginGuiInfo.new(
		Enum.InitialDockState.Float,
		false, -- initial enabled
		false, -- override restore
		380,
		480,
		300,
		240
	)
	local widget = plugin:CreateDockWidgetPluginGui("FER_Main", widgetInfo)
	widget.Title = "FER"
	widget.Name = "FER"

	local root = Instance.new("Frame")
	root.Name = "Root"
	root.Size = UDim2.fromScale(1, 1)
	root.BackgroundColor3 = Color3.fromRGB(30, 30, 30)
	root.BorderSizePixel = 0
	root.Parent = widget

	local padding = Instance.new("UIPadding")
	padding.PaddingTop = UDim.new(0, 8)
	padding.PaddingBottom = UDim.new(0, 8)
	padding.PaddingLeft = UDim.new(0, 8)
	padding.PaddingRight = UDim.new(0, 8)
	padding.Parent = root

	local layout = Instance.new("UIListLayout")
	layout.SortOrder = Enum.SortOrder.LayoutOrder
	layout.Padding = UDim.new(0, 6)
	layout.Parent = root

	local function makeLabel(text: string, order: number): TextLabel
		local label = Instance.new("TextLabel")
		label.BackgroundTransparency = 1
		label.Size = UDim2.new(1, 0, 0, 18)
		label.Font = Enum.Font.SourceSans
		label.TextSize = 14
		label.TextXAlignment = Enum.TextXAlignment.Left
		label.TextColor3 = Color3.fromRGB(220, 220, 220)
		label.Text = text
		label.LayoutOrder = order
		label.Parent = root
		return label
	end

	-- Place card (Studio is the source of place identity).
	local placeCard = Instance.new("Frame")
	placeCard.Name = "PlaceCard"
	placeCard.Size = UDim2.new(1, 0, 0, 52)
	placeCard.BackgroundColor3 = Color3.fromRGB(40, 40, 44)
	placeCard.BorderSizePixel = 0
	placeCard.LayoutOrder = 1
	placeCard.Parent = root

	local cardCorner = Instance.new("UICorner")
	cardCorner.CornerRadius = UDim.new(0, 4)
	cardCorner.Parent = placeCard

	local cardPad = Instance.new("UIPadding")
	cardPad.PaddingTop = UDim.new(0, 8)
	cardPad.PaddingBottom = UDim.new(0, 8)
	cardPad.PaddingLeft = UDim.new(0, 10)
	cardPad.PaddingRight = UDim.new(0, 10)
	cardPad.Parent = placeCard

	local placeTitle = Instance.new("TextLabel")
	placeTitle.BackgroundTransparency = 1
	placeTitle.Size = UDim2.new(1, 0, 0, 18)
	placeTitle.Position = UDim2.fromOffset(0, 0)
	placeTitle.Font = Enum.Font.SourceSansBold
	placeTitle.TextSize = 15
	placeTitle.TextXAlignment = Enum.TextXAlignment.Left
	placeTitle.TextColor3 = Color3.fromRGB(240, 240, 240)
	placeTitle.Text = "Place"
	placeTitle.Parent = placeCard

	local placeMeta = Instance.new("TextLabel")
	placeMeta.BackgroundTransparency = 1
	placeMeta.Size = UDim2.new(1, 0, 0, 16)
	placeMeta.Position = UDim2.fromOffset(0, 20)
	placeMeta.Font = Enum.Font.Code
	placeMeta.TextSize = 12
	placeMeta.TextXAlignment = Enum.TextXAlignment.Left
	placeMeta.TextColor3 = Color3.fromRGB(160, 160, 170)
	placeMeta.Text = "PlaceId: unpublished"
	placeMeta.Parent = placeCard

	local function refreshPlaceCard()
		local live = ProjectSettings.getLivePlace()
		placeTitle.Text = live.placeName
		if live.placeId > 0 then
			placeMeta.Text = string.format("PlaceId: %d  ·  published", live.placeId)
		else
			placeMeta.Text = "PlaceId: unpublished  ·  name-based identity"
		end
	end
	refreshPlaceCard()

	makeLabel("Project name", 2)

	local nameBox = Instance.new("TextBox")
	nameBox.Size = UDim2.new(1, 0, 0, 28)
	nameBox.ClearTextOnFocus = false
	nameBox.Font = Enum.Font.SourceSans
	nameBox.TextSize = 16
	nameBox.TextXAlignment = Enum.TextXAlignment.Left
	nameBox.TextColor3 = Color3.fromRGB(240, 240, 240)
	nameBox.BackgroundColor3 = Color3.fromRGB(45, 45, 45)
	nameBox.BorderSizePixel = 0
	nameBox.PlaceholderText = "human label (defaults to place name)"
	nameBox.Text = ProjectSettings.suggestProjectName()
	nameBox.LayoutOrder = 3
	nameBox.Parent = root

	local nameCorner = Instance.new("UICorner")
	nameCorner.CornerRadius = UDim.new(0, 3)
	nameCorner.Parent = nameBox

	local statusLabel = makeLabel("Status: disconnected", 4)
	statusLabel.TextColor3 = Color3.fromRGB(180, 180, 100)

	-- Primary actions: New project | Open / Connect
	local primaryRow = Instance.new("Frame")
	primaryRow.BackgroundTransparency = 1
	primaryRow.Size = UDim2.new(1, 0, 0, 32)
	primaryRow.LayoutOrder = 5
	primaryRow.Parent = root

	local primaryLayout = Instance.new("UIListLayout")
	primaryLayout.FillDirection = Enum.FillDirection.Horizontal
	primaryLayout.Padding = UDim.new(0, 6)
	primaryLayout.Parent = primaryRow

	local function makeButton(text: string, order: number, color: Color3): TextButton
		local btn = Instance.new("TextButton")
		btn.Size = UDim2.new(0.5, -3, 1, 0)
		btn.Font = Enum.Font.SourceSansBold
		btn.TextSize = 14
		btn.Text = text
		btn.TextColor3 = Color3.fromRGB(255, 255, 255)
		btn.BackgroundColor3 = color
		btn.BorderSizePixel = 0
		btn.LayoutOrder = order
		btn.AutoButtonColor = true
		btn.Parent = primaryRow
		local c = Instance.new("UICorner")
		c.CornerRadius = UDim.new(0, 3)
		c.Parent = btn
		return btn
	end

	local newBtn = makeButton("New project", 1, Color3.fromRGB(35, 134, 54))
	local connectBtn = makeButton("Open / Connect", 2, Color3.fromRGB(0, 120, 200))

	local secondaryRow = Instance.new("Frame")
	secondaryRow.BackgroundTransparency = 1
	secondaryRow.Size = UDim2.new(1, 0, 0, 28)
	secondaryRow.LayoutOrder = 6
	secondaryRow.Parent = root

	local secondaryLayout = Instance.new("UIListLayout")
	secondaryLayout.FillDirection = Enum.FillDirection.Horizontal
	secondaryLayout.Padding = UDim.new(0, 6)
	secondaryLayout.Parent = secondaryRow

	local disconnectBtn = Instance.new("TextButton")
	disconnectBtn.Size = UDim2.new(1, 0, 1, 0)
	disconnectBtn.Font = Enum.Font.SourceSansBold
	disconnectBtn.TextSize = 13
	disconnectBtn.Text = "Disconnect"
	disconnectBtn.TextColor3 = Color3.fromRGB(255, 255, 255)
	disconnectBtn.BackgroundColor3 = Color3.fromRGB(120, 60, 60)
	disconnectBtn.BorderSizePixel = 0
	disconnectBtn.AutoButtonColor = true
	disconnectBtn.Parent = secondaryRow
	local discCorner = Instance.new("UICorner")
	discCorner.CornerRadius = UDim.new(0, 3)
	discCorner.Parent = disconnectBtn

	makeLabel("Log", 7)

	local logFrame = Instance.new("ScrollingFrame")
	logFrame.Size = UDim2.new(1, 0, 1, -200)
	logFrame.BackgroundColor3 = Color3.fromRGB(20, 20, 20)
	logFrame.BorderSizePixel = 0
	logFrame.ScrollBarThickness = 6
	logFrame.CanvasSize = UDim2.new(0, 0, 0, 0)
	logFrame.LayoutOrder = 8
	logFrame.AutomaticCanvasSize = Enum.AutomaticSize.Y
	logFrame.Parent = root

	local logLayout = Instance.new("UIListLayout")
	logLayout.SortOrder = Enum.SortOrder.LayoutOrder
	logLayout.Parent = logFrame

	local logPad = Instance.new("UIPadding")
	logPad.PaddingLeft = UDim.new(0, 4)
	logPad.PaddingRight = UDim.new(0, 4)
	logPad.PaddingTop = UDim.new(0, 4)
	logPad.Parent = logFrame

	local logOrder = 0
	local function appendLog(line: string)
		logOrder += 1
		local label = Instance.new("TextLabel")
		label.BackgroundTransparency = 1
		label.Size = UDim2.new(1, -8, 0, 0)
		label.AutomaticSize = Enum.AutomaticSize.Y
		label.Font = Enum.Font.Code
		label.TextSize = 12
		label.TextXAlignment = Enum.TextXAlignment.Left
		label.TextYAlignment = Enum.TextYAlignment.Top
		label.TextWrapped = true
		label.TextColor3 = Color3.fromRGB(200, 200, 200)
		label.Text = os.date("%H:%M:%S") .. "  " .. line
		label.LayoutOrder = logOrder
		label.Parent = logFrame
		task.defer(function()
			logFrame.CanvasPosition = Vector2.new(0, logFrame.AbsoluteCanvasSize.Y)
		end)
	end

	local function setStatus(connected: boolean, detail: string)
		if connected then
			statusLabel.Text = "Status: connected — " .. detail
			statusLabel.TextColor3 = Color3.fromRGB(120, 200, 120)
		else
			statusLabel.Text = "Status: " .. detail
			statusLabel.TextColor3 = Color3.fromRGB(180, 180, 100)
		end
	end

	local function trimName(): string
		return string.gsub(nameBox.Text, "^%s*(.-)%s*$", "%1")
	end

	local function startConnect(intent: string)
		refreshPlaceCard()
		local name = trimName()
		if name == "" then
			local live = ProjectSettings.getLivePlace()
			name = live.placeName
			if name == "" or name == "Place" then
				name = "my-game"
			end
			nameBox.Text = name
		end
		ProjectSettings.setProjectName(name)
		local live = ProjectSettings.getLivePlace()
		local action = if intent == "create" then "creating project" else "connecting"
		appendLog(string.format("%s as %s (placeId=%s)", action, name, tostring(live.placeId)))
		task.spawn(function()
			client.connect(name, {
				intent = intent,
				placeId = live.placeId,
				placeName = live.placeName,
			})
		end)
	end

	newBtn.MouseButton1Click:Connect(function()
		startConnect("create")
	end)

	connectBtn.MouseButton1Click:Connect(function()
		startConnect("connect")
	end)

	disconnectBtn.MouseButton1Click:Connect(function()
		client.disconnect()
	end)

	nameBox.FocusLost:Connect(function()
		local name = trimName()
		if name ~= "" then
			ProjectSettings.setProjectName(name)
		end
	end)

	toggleButton.Click:Connect(function()
		widget.Enabled = not widget.Enabled
		if widget.Enabled then
			refreshPlaceCard()
		end
	end)

	widget:GetPropertyChangedSignal("Enabled"):Connect(function()
		toggleButton:SetActive(widget.Enabled)
		if widget.Enabled then
			refreshPlaceCard()
		end
	end)

	appendLog("FER project hub ready.")
	appendLog("New project = create/bind a local folder in VS Code for this place.")
	appendLog("Open / Connect = reconnect an existing project.")
	appendLog(Permissions.scriptInjectionNote())

	return {
		setStatus = setStatus,
		log = appendLog,
		getProjectName = trimName,
	}
end

return UI
