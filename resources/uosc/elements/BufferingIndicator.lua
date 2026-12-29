local Element = require('elements/Element')

---@class BufferingIndicator : Element
local BufferingIndicator = class(Element)

function BufferingIndicator:new() return Class.new(self) --[[@as BufferingIndicator]] end
function BufferingIndicator:init()
	Element.init(self, 'buffering_indicator', {ignores_curtain = true, render_order = 100})
	self.enabled = false
	self.is_loading = false
	self.is_seeking_event = false
	self.paused_for_cache = false
	self.cache_buffering = 100
	self.cache_speed = 0
	self._last_sample_time = 0
	self._last_total_bytes = nil
	self._measured_speed = 0
	self._shown_speed = 0
	self._last_speed_time = 0
	self._last_label_update = 0
	self._pending_enable = false
	self._show_timer = nil

	-- Steady 30fps timer while visible; avoid recursive request_render() in render()
	self._timer = mp.add_periodic_timer(0.033, function()
		if self.enabled then
			request_render()
		else
			self._timer:stop()
		end
	end)
	self._timer:stop()

	local function reset_metrics()
		self.cache_speed = 0
		self._last_sample_time = 0
		self._last_total_bytes = nil
		self._measured_speed = 0
		self._shown_speed = 0
		self._last_speed_time = 0
		self._last_label_update = 0
	end

	-- 1. File loading events
	mp.register_event('start-file', function()
		self.is_loading = true
		self.is_seeking_event = false
		reset_metrics()
		self:decide_enabled()
	end)

	mp.register_event('playback-restart', function()
		local idle = mp.get_property_bool('core-idle', false)
		local time_pos = mp.get_property_number('time-pos')
		self.is_seeking_event = false
		if not idle and time_pos ~= nil then
			self.is_loading = false
		end
		self:decide_enabled()
	end)

	mp.register_event('end-file', function()
		self.is_loading = false
		self.is_seeking_event = false
		reset_metrics()
		self:decide_enabled()
	end)

	mp.register_event('seek', function()
		self.is_seeking_event = true
		self:decide_enabled()
	end)

	-- 2. Buffer/Cache property observers
	mp.observe_property('paused-for-cache', 'bool', function(_, val)
		self.paused_for_cache = val or false
		self:decide_enabled()
	end)

	mp.observe_property('cache-buffering-state', 'number', function(_, val)
		self.cache_buffering = val or 100
		self:decide_enabled()
	end)

	mp.observe_property('cache-speed', 'number', function(_, val)
		self.cache_speed = val or 0
	end)

	mp.observe_property('core-idle', 'bool', function(_, val)
		if val == false and mp.get_property_number('time-pos') ~= nil then
			self.is_loading = false
		end
		self:decide_enabled()
	end)

	mp.observe_property('seeking', 'bool', function(_, val)
		if val == false then
			self.is_seeking_event = false
		end
		self:decide_enabled()
	end)

	mp.observe_property('pause', 'bool', function()
		self:decide_enabled()
	end)

	mp.observe_property('time-pos', 'number', function(_, val)
		if val ~= nil and self.is_loading then
			local idle = mp.get_property_bool('core-idle', false)
			if not idle then
				self.is_loading = false
				self:decide_enabled()
			end
		end
	end)

	self:decide_enabled()
end

function BufferingIndicator:_cancel_show_timer()
	if self._show_timer then
		self._show_timer:kill()
		self._show_timer = nil
	end
	self._pending_enable = false
end

function BufferingIndicator:_set_enabled(active)
	local was_enabled = self.enabled
	self.enabled = active
	if self.enabled then
		if not self._timer:is_enabled() then
			self._timer:resume()
		end
	else
		if self._timer:is_enabled() then
			self._timer:stop()
		end
	end
	if was_enabled ~= self.enabled then
		request_render()
	end
end

function BufferingIndicator:decide_enabled()
	local is_stalled = self.paused_for_cache
	local is_seeking = mp.get_property_bool('seeking', false) or self.is_seeking_event
	local is_idle = mp.get_property_bool('core-idle', false)
	local is_paused = mp.get_property_bool('pause', false)
	local eof = mp.get_property_bool('eof-reached', false)

	local should_enable = false
	if not eof then
		if self.is_loading or is_stalled or is_seeking then
			should_enable = true
		elseif is_idle and not is_paused then
			should_enable = true
		end
	end

	if should_enable then
		if not self.enabled and not self._pending_enable then
			self._pending_enable = true
			local delay = (self.is_loading or is_seeking) and 0.08 or 0.15
			self._show_timer = mp.add_timeout(delay, function()
				self._show_timer = nil
				self._pending_enable = false
				self:_set_enabled(true)
			end)
		end
	else
		self:_cancel_show_timer()
		self:_set_enabled(false)
	end
end

function BufferingIndicator:destroy()
	self:_cancel_show_timer()
	if self._timer then
		self._timer:kill()
	end
	Element.destroy(self)
end

function BufferingIndicator:sample_speed()
	local now = mp.get_time()
	local instant = mp.get_property_number('cache-speed', 0) or self.cache_speed or 0
	local dcs = mp.get_property_native('demuxer-cache-state')
	if instant <= 0 and type(dcs) == 'table' and dcs['raw-input-rate'] then
		instant = tonumber(dcs['raw-input-rate']) or 0
	end

	if type(dcs) == 'table' then
		local total_bytes = tonumber(dcs['total-bytes'] or dcs['fw-bytes'])
		if total_bytes ~= nil then
			if self._last_total_bytes == nil or self._last_sample_time <= 0 then
				self._last_total_bytes = total_bytes
				self._last_sample_time = now
			elseif now - self._last_sample_time >= 0.25 then
				local dt = now - self._last_sample_time
				if instant <= 0 and total_bytes > self._last_total_bytes then
					instant = (total_bytes - self._last_total_bytes) / dt
				end
				self._last_total_bytes = total_bytes
				self._last_sample_time = now
			end
		end
	end

	if instant > 0 then
		if self._measured_speed > 0 then
			self._measured_speed = self._measured_speed * 0.7 + instant * 0.3
		else
			self._measured_speed = instant
		end
		self._last_speed_time = now
	elseif now - self._last_speed_time > 2.0 then
		self._measured_speed = 0
	end

	-- Throttle displayed speed updates to at most once every 0.6s so digits never jitter
	if self._last_label_update <= 0 or (now - self._last_label_update >= 0.6) then
		self._shown_speed = self._measured_speed
		self._last_label_update = now
	end

	return self._shown_speed
end

local function format_speed(bytes)
	if bytes >= 1024 * 1024 then
		return string.format('%.1f MB/s', bytes / (1024 * 1024))
	elseif bytes >= 1024 then
		return string.format('%.0f KB/s', bytes / 1024)
	end
	return ''
end

local function draw_arc_ribbon(ass, cx, cy, r_inner, r_outer, start_angle, arc_span, color, opacity)
	local steps = 20
	local tags = '\\pos(0,0)\\rDefault\\an7\\blur0\\bord0\\1c&H' .. color .. ass.opacity(nil, opacity)
	ass:new_event()
	ass.text = ass.text .. '{' .. tags .. '}'
	ass:draw_start()
	for i = 0, steps do
		local theta = start_angle + (arc_span * i / steps)
		local x = cx + r_outer * math.cos(theta)
		local y = cy + r_outer * math.sin(theta)
		if i == 0 then
			ass:move_to(x, y)
		else
			ass:line_to(x, y)
		end
	end
	for i = steps, 0, -1 do
		local theta = start_angle + (arc_span * i / steps)
		local x = cx + r_inner * math.cos(theta)
		local y = cy + r_inner * math.sin(theta)
		ass:line_to(x, y)
	end
	ass:draw_stop()
end

function BufferingIndicator:render()
	local ass = assdraw.ass_new()
	local bg_opacity = (config.opacity and config.opacity.buffering_indicator) or 0.2
	ass:rect(0, 0, display.width, display.height, {color = bg, opacity = bg_opacity})

	local scale = math.max(0.85, math.min(1.4, math.min(display.width, display.height) / 720))
	local menu_open = Elements.menu and Elements.menu:is_alive()
	local opacity = menu_open and 0.35 or 0.96

	local speed_bytes = self:sample_speed()
	local line1 = (self.paused_for_cache and self.cache_buffering < 100)
		and string.format('正在缓冲 %d%%', round(self.cache_buffering))
		or '正在加载'
	local line2 = speed_bytes >= 1024 and format_speed(speed_bytes) or ''

	local cx = display.width / 2
	local cy = display.height / 2
	local radius = round(14 * scale)
	local stroke = math.max(2, round(2.5 * scale))
	local card_w = math.max(132, round(144 * scale))
	local card_h = line2 ~= '' and round(106 * scale) or round(88 * scale)
	local card_ax = cx - card_w / 2
	local card_ay = cy - card_h / 2
	local card_bx = cx + card_w / 2
	local card_by = cy + card_h / 2

	-- Compact glass pill card matching QY Player dark theme (#16161a -> ASS BGR 1a1616)
	ass:rect(card_ax, card_ay, card_bx, card_by, {
		color = '1a1616',
		border = 1,
		border_color = fg,
		radius = round(14 * scale),
		opacity = {primary = 0.80 * opacity, border = 0.14 * opacity},
	})

	-- Mathematically centered vector ring spinner (zero glyph jitter)
	local spinner_y = card_ay + round(30 * scale)
	ass:circle(cx, spinner_y, radius, {
		color = '1a1616',
		border = stroke,
		border_color = fg,
		opacity = {primary = 0, border = 0.16 * opacity},
	})
	local angle0 = (mp.get_time() * 0.75 % 1) * math.pi * 2
	draw_arc_ribbon(ass, cx, spinner_y, radius - stroke / 2, radius + stroke / 2, angle0, math.rad(105), fg, 0.92 * opacity)

	-- Fixed stable text layout (primary label + secondary speed line)
	local line1_y = card_ay + round(58 * scale)
	ass:txt(cx, line1_y, 5, line1, {
		size = round(13 * scale),
		color = fg,
		opacity = 0.92 * opacity,
		bold = true,
	})

	if line2 ~= '' then
		ass:txt(cx, card_ay + round(79 * scale), 5, line2, {
			size = round(12 * scale),
			color = fg,
			opacity = 0.62 * opacity,
		})
	end

	return ass
end

return BufferingIndicator
