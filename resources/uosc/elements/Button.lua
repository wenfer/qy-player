local Element = require('elements/Element')

---@alias ButtonProps {icon: string; on_click?: function; is_clickable?: boolean; anchor_id?: string; active?: boolean; badge?: string|number; foreground?: string; background?: string; tooltip?: string}

---@class Button : Element
local Button = class(Element)

---@param id string
---@param props ButtonProps
function Button:new(id, props) return Class.new(self, id, props) --[[@as Button]] end
---@param id string
---@param props ButtonProps
function Button:init(id, props)
	self.icon = props.icon
	self.active = props.active
	self.tooltip = props.tooltip
	self.badge = props.badge
	self.foreground = props.foreground or fg
	self.background = props.background or bg
	self.is_clickable = true
	---@type fun()|nil
	self.on_click = props.on_click
	Element.init(self, id, props)
end

function Button:on_coordinates() self.font_size = round((self.by - self.ay) * 0.7) end
function Button:handle_cursor_click()
	if not self.on_click or not self.is_clickable then return end
	-- We delay the callback to next tick, otherwise we are risking race
	-- conditions as we are in the middle of event dispatching.
	-- For example, handler might add a menu to the end of the element stack, and that
	-- than picks up this click event we are in right now, and instantly closes itself.
	mp.add_timeout(0.01, self.on_click)
end

function Button:render()
	local visibility = self:get_visibility()
	if visibility <= 0 then return end
	local is_clickable = self.is_clickable and self.on_click ~= nil
	if is_clickable then
		cursor:zone('primary_click', self, function() self:handle_cursor_click() end)
	end

	local ass = assdraw.ass_new()
	local is_hover = self.proximity_raw <= 0

	local btn_w = self.bx - self.ax
	local btn_h = self.by - self.ay
	local radius = math.min(btn_w, btn_h) / 2
	local cx, cy = round(self.ax + btn_w / 2), round(self.ay + btn_h / 2)

	-- Tooltip on hover
	if is_hover and self.tooltip then ass:tooltip(self, self.tooltip) end

	-- 1. Primary Hero Button (Apple 白底圆球核心播放/暂停按钮)
	if self.is_primary then
		local bg_opacity = is_hover and 1.0 or 0.95

		-- 苹果风格纯白圆形高亮底座
		ass:circle(cx, cy, radius, {
			color = 'ffffff',
			opacity = visibility * bg_opacity,
			border = 1,
			border_color = '202020',
		})

		-- 黑色高对比矢量图标（无黑边描边杂质）
		local icon_size = round(radius * 1.25)
		ass:icon(cx, cy, icon_size, self.icon, {
			color = '18181b',
			border = 0,
			opacity = visibility,
		})
		return ass
	end

	-- 2. Secondary Buttons (统一为正圆形毛玻璃底座，消除方圆不一与杂乱感)
	local bg_color, bg_opacity, border_color, border_w
	local icon_color, icon_opacity

	if self.active then
		-- 激活状态（例如全屏状态或开启字幕）：纯白高亮底座 + 纯黑图标
		bg_color = 'ffffff'
		bg_opacity = is_hover and 0.95 or 0.85
		border_color = 'ffffff'
		border_w = 0
		icon_color = '18181b'
		icon_opacity = 1.0
	elseif is_hover and is_clickable then
		-- 悬停状态：白润微透光感（Apple 磨砂质感），平滑响应交互
		bg_color = 'ffffff'
		bg_opacity = 0.28
		border_color = 'ffffff'
		border_w = 1
		icon_color = 'ffffff'
		icon_opacity = 1.0
	else
		-- 常规静置状态：半透明深色微光磨砂 + 深灰轮廓
		bg_color = '18181b'
		bg_opacity = is_clickable and 0.45 or 0.20
		border_color = is_clickable and '303030' or '222225'
		border_w = 1
		icon_color = is_clickable and 'ffffff' or '707075'
		icon_opacity = is_clickable and 0.88 or 0.35
	end

	-- 绘制精致正圆形底座
	ass:circle(cx, cy, radius, {
		color = bg_color,
		opacity = visibility * bg_opacity,
		border = border_w,
		border_color = border_color,
	})

	-- Badge (角标数字)
	local icon_clip
	if self.badge then
		local badge_font_size = self.font_size * 0.55
		local badge_opts = {size = badge_font_size, color = self.active and 'ffffff' or '18181b', opacity = visibility}
		local badge_width = text_width(self.badge, badge_opts)
		local width, height = math.ceil(badge_width + (badge_font_size / 7) * 2), math.ceil(badge_font_size * 0.93)
		local bx, by = self.bx - 1, self.by - 1
		ass:rect(bx - width, by - height, bx, by, {
			color = self.active and '18181b' or 'ffffff',
			radius = 3,
			opacity = visibility,
			border = 0,
		})
		ass:txt(bx - width / 2, by - height / 2, 5, self.badge, badge_opts)

		local clip_border = math.max(self.font_size / 20, 1)
		local clip_path = assdraw.ass_new()
		clip_path:round_rect_cw(
			math.floor((bx - width) - clip_border), math.floor((by - height) - clip_border), bx, by, 3
		)
		icon_clip = '\\iclip(' .. clip_path.scale .. ', ' .. clip_path.text .. ')'
	end

	-- 绘制图标：矢量居中，border = 0 彻底消除文字黑描边杂质
	local icon_size = round(radius * 1.05)
	ass:icon(cx, cy, icon_size, self.icon, {
		color = icon_color,
		border = 0,
		opacity = visibility * icon_opacity,
		clip = icon_clip,
	})

	return ass
end

return Button
