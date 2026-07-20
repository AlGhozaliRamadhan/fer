--[[
	FER DockWidget: project name, connect/disconnect, status log.
]]

local ProjectSettings = require(script.Parent.engine.ProjectSettings)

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
		"Open FER bridge panel",
		"" -- no icon for v1
	)
	toggleButton.ClickableWhenViewportHidden = true

	local widgetInfo = DockWidgetPluginGuiInfo.new(
		Enum.InitialDockState.Float,
		false, -- initial enabled
		false, -- override restore
		360,
		420,
		280,
		200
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

	makeLabel("Project name", 1)

	local nameBox = Instance.new("TextBox")
	nameBox.Size = UDim2.new(1, 0, 0, 28)
	nameBox.ClearTextOnFocus = false
	nameBox.Font = Enum.Font.SourceSans
	nameBox.TextSize = 16
	nameBox.TextXAlignment = Enum.TextXAlignment.Left
	nameBox.TextColor3 = Color3.fromRGB(240, 240, 240)
	nameBox.BackgroundColor3 = Color3.fromRGB(45, 45, 45)
	nameBox.BorderSizePixel = 0
	nameBox.PlaceholderText = "must match .fer/config.json"
	nameBox.Text = ProjectSettings.getProjectName()
	nameBox.LayoutOrder = 2
	nameBox.Parent = root

	local statusLabel = makeLabel("Status: disconnected", 3)
	statusLabel.TextColor3 = Color3.fromRGB(180, 180, 100)

	local buttonRow = Instance.new("Frame")
	buttonRow.BackgroundTransparency = 1
	buttonRow.Size = UDim2.new(1, 0, 0, 30)
	buttonRow.LayoutOrder = 4
	buttonRow.Parent = root

	local rowLayout = Instance.new("UIListLayout")
	rowLayout.FillDirection = Enum.FillDirection.Horizontal
	rowLayout.Padding = UDim.new(0, 6)
	rowLayout.Parent = buttonRow

	local function makeButton(text: string, order: number): TextButton
		local btn = Instance.new("TextButton")
		btn.Size = UDim2.new(0.5, -3, 1, 0)
		btn.Font = Enum.Font.SourceSansBold
		btn.TextSize = 14
		btn.Text = text
		btn.TextColor3 = Color3.fromRGB(255, 255, 255)
		btn.BackgroundColor3 = Color3.fromRGB(0, 120, 200)
		btn.BorderSizePixel = 0
		btn.LayoutOrder = order
		btn.AutoButtonColor = true
		btn.Parent = buttonRow
		return btn
	end

	local connectBtn = makeButton("Connect", 1)
	local disconnectBtn = makeButton("Disconnect", 2)
	disconnectBtn.BackgroundColor3 = Color3.fromRGB(120, 60, 60)

	makeLabel("Log", 5)

	local logFrame = Instance.new("ScrollingFrame")
	logFrame.Size = UDim2.new(1, 0, 1, -140)
	logFrame.BackgroundColor3 = Color3.fromRGB(20, 20, 20)
	logFrame.BorderSizePixel = 0
	logFrame.ScrollBarThickness = 6
	logFrame.CanvasSize = UDim2.new(0, 0, 0, 0)
	logFrame.LayoutOrder = 6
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

	connectBtn.MouseButton1Click:Connect(function()
		local name = string.gsub(nameBox.Text, "^%s*(.-)%s*$", "%1")
		if name == "" then
			appendLog("projectName is required")
			setStatus(false, "projectName required")
			return
		end
		ProjectSettings.setProjectName(name)
		nameBox.Text = name
		appendLog("connecting as " .. name)
		task.spawn(function()
			client.connect(name)
		end)
	end)

	disconnectBtn.MouseButton1Click:Connect(function()
		client.disconnect()
	end)

	nameBox.FocusLost:Connect(function()
		local name = string.gsub(nameBox.Text, "^%s*(.-)%s*$", "%1")
		if name ~= "" then
			ProjectSettings.setProjectName(name)
		end
	end)

	toggleButton.Click:Connect(function()
		widget.Enabled = not widget.Enabled
	end)

	widget:GetPropertyChangedSignal("Enabled"):Connect(function()
		toggleButton:SetActive(widget.Enabled)
	end)

	appendLog("FER plugin ready. Set project name to match the VS Code project, then Connect.")
	appendLog(require(script.Parent.engine.Permissions).scriptInjectionNote())

	return {
		setStatus = setStatus,
		log = appendLog,
		getProjectName = function()
			return string.gsub(nameBox.Text, "^%s*(.-)%s*$", "%1")
		end,
	}
end

return UI
