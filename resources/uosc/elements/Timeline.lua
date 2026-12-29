local Element = require('elements/Element')

---@class Timeline : Element
local Timeline = class(Element)

function Timeline:new() return Class.new(self) --[[@as Timeline]] end
function Timeline:init()
	Element.init(self, 'timeline', {render_order = 5})
	---@type false|{pause: boolean, distance: number, last: {x: number, y: number}}
	self.pressed = false
	self.obstructed = false
	self.size = 0
	self.progress_size = 0
	self.min_progress_size = 0 -- used for `flash-progress`
	self.font_size = 0
	self.top_border = 0
	self.line_width = 0
	self.progress_line_width = 0
	self.is_hovered = false
	self.has_thumbnail = false
	self.heatmap = nil

	self:decide_progress_size()
	self:update_dimensions()

	-- Load Youtube heatmap data if available
	self:register_mp_event('file-loaded', function()
		self.heatmap = load_youtube_heatmap()
	end)
	-- Release any dragging and clear heatmap when file gets unloaded
	self:register_mp_event('end-file', function()
		self.pressed = false
		self.heatmap = nil
	end)
end

function Timeline:get_visibility()
	return math.max(Elements:maybe('controls', 'get_visibility') or 0, Element.get_visibility(self))
end

function Timeline:decide_enabled()
	local previous = self.enabled
	self.enabled = not self.obstructed and state.duration ~= nil and state.duration > 0 and state.time ~= nil
	if self.enabled ~= previous then Elements:trigger('timeline_enabled', self.enabled) end
end

function Timeline:get_effective_size()
	if Elements:v('speed', 'dragging') then return self.size end
	local progress_size = math.max(self.min_progress_size, self.progress_size)
	return progress_size + math.ceil((self.size - self.progress_size) * self:get_visibility())
end

function Timeline:get_is_hovered() return self.enabled and self.is_hovered end

function Timeline:update_dimensions()
	self.size = round(options.timeline_size * state.scale)
	self.top_border = round(options.timeline_border * state.scale)
	self.line_width = round(options.timeline_line_width * state.scale)
	self.progress_line_width = round(options.progress_line_width * state.scale)
	self.font_size = math.floor(math.min((self.size + 60 * state.scale) * 0.2, self.size * 0.96) * options.font_scale)
	local window_border_size = Elements:v('window_border', 'size', 0)
	self.ax = window_border_size
	self.ay = display.height - window_border_size - self.size - self.top_border
	self.bx = display.width - window_border_size
	self.by = display.height - window_border_size
	self.width = self.bx - self.ax
	self.chapter_size = math.max((self.by - self.ay) / 10, 3)
	self.chapter_size_hover = self.chapter_size * 2

	-- Disable if not enough space
	local available_space = display.height - window_border_size * 2 - Elements:v('top_bar', 'size', 0)
	self.obstructed = available_space < self.size + 10
	self:decide_enabled()
end

function Timeline:decide_progress_size()
	local show = options.progress == 'always'
		or (options.progress == 'fullscreen' and state.fullormaxed)
		or (options.progress == 'windowed' and not state.fullormaxed)
	self.progress_size = show and options.progress_size or 0
end

function Timeline:toggle_progress()
	local current = self.progress_size
	self:tween_property('progress_size', current, current > 0 and 0 or options.progress_size)
	request_render()
end

function Timeline:flash_progress()
	if self.enabled and options.flash_duration > 0 then
		if not self._flash_progress_timer then
			self._flash_progress_timer = mp.add_timeout(options.flash_duration / 1000, function()
				self:tween_property('min_progress_size', options.progress_size, 0)
			end)
			self._flash_progress_timer:kill()
		end

		self:tween_stop()
		self.min_progress_size = options.progress_size
		request_render()
		self._flash_progress_timer.timeout = options.flash_duration / 1000
		self._flash_progress_timer:kill()
		self._flash_progress_timer:resume()
	end
end

function Timeline:get_track_bounds()
	local visibility = self:get_visibility()
	local bax, bbx = self.ax, self.bx
	local margin_x = round(20 * state.scale)
	local text_gap = round(12 * state.scale)

	if visibility > 0 and state.duration and state.duration > 0 then
		local time_opts = {size = self.font_size, opacity = 1, border = options.text_border * state.scale}
		local elapsed_str = state.time_human or '00:00'
		local dest_str = state.destination_time_human
		if not dest_str and state.time and state.duration then
			dest_str = format_time((state.time - state.duration) / (state.speed or 1), state.duration)
		end
		dest_str = dest_str or '-00:00'

		local elapsed_w = timestamp_width(elapsed_str, time_opts)
		local dest_w = timestamp_width(dest_str, time_opts)
		local track_ax = bax + margin_x + elapsed_w + text_gap
		local track_bx = bbx - margin_x - dest_w - text_gap
		if track_bx - track_ax >= 60 then
			return track_ax, track_bx, elapsed_str, dest_str
		end
	end
	return bax + margin_x, bbx - margin_x, nil, nil
end

function Timeline:get_time_at_x(x)
	if not state.duration or state.duration <= 0 then return 0 end
	local track_ax, track_bx = self:get_track_bounds()
	local track_width = track_bx - track_ax
	if track_width <= 0 then return 0 end
	local progress = clamp(0, (x - track_ax) / track_width, 1)
	return state.duration * progress
end

---@param fast? boolean
function Timeline:set_from_cursor(fast)
	if state.time and state.duration then
		local use_keyframes = fast or mp.get_property_bool('demuxer-via-network', false)
		mp.commandv('seek', self:get_time_at_x(cursor.x), use_keyframes and 'absolute+keyframes' or 'absolute+exact')
	end
end

function Timeline:clear_thumbnail()
	if self.has_thumbnail then
		mp.commandv('script-message-to', 'thumbfast', 'clear')
		self.has_thumbnail = false
	end
end

function Timeline:handle_cursor_down()
	self.pressed = {
		pause = state.pause,
		distance = 0,
		last = {x = cursor.x, y = cursor.y},
		last_seek_at = mp.get_time(),
		pending_seek = false,
	}
	mp.set_property_native('pause', true)
	self:set_from_cursor()
end
function Timeline:on_prop_duration() self:decide_enabled() end
function Timeline:on_prop_time() self:decide_enabled() end
function Timeline:on_prop_border() self:update_dimensions() end
function Timeline:on_prop_title_bar() self:update_dimensions() end
function Timeline:on_prop_fullormaxed()
	self:decide_progress_size()
	self:update_dimensions()
end
function Timeline:on_display() self:update_dimensions() end
function Timeline:on_options()
	self:decide_progress_size()
	self:update_dimensions()
end
function Timeline:handle_cursor_up()
	if self.pressed then
		if self.pressed.pending_seek then
			self:set_from_cursor()
		end
		mp.set_property_native('pause', self.pressed.pause)
		self.pressed = false
	end
end
function Timeline:on_global_mouse_leave()
	self.pressed = false
end

function Timeline:on_global_mouse_move()
	if self.pressed then
		self.pressed.distance = self.pressed.distance + get_point_to_point_proximity(self.pressed.last, cursor)
		self.pressed.last.x, self.pressed.last.y = cursor.x, cursor.y
		local now = mp.get_time()
		if (now - (self.pressed.last_seek_at or 0)) < 0.08 then
			self.pressed.pending_seek = true
			return
		end
		self.pressed.last_seek_at = now
		self.pressed.pending_seek = false
		if state.is_video and math.abs(cursor:get_velocity().x) / self.width * state.duration > 30 then
			self:set_from_cursor(true)
		else
			self:set_from_cursor()
		end
	end
end

function Timeline:cursor_command(command)
	if type(command) == 'string' and #command > 0 and state.time and state.duration then
		local expanded_command = command:gsub("{time}", self:get_time_at_x(cursor.x))
		mp.command(expanded_command)
	end
end

function Timeline:render()
	if self.size == 0 then
		self:clear_thumbnail()
		return
	end

	local size = self:get_effective_size()
	local visibility = self:get_visibility()
	self.is_hovered = false

	if size < 1 then
		self:clear_thumbnail()
		return
	end

	if self.proximity_raw <= 0 then
		self.is_hovered = true
	end
	if visibility > 0 then
		cursor:zone('primary_down', self, function()
			self:handle_cursor_down()
			cursor:once('primary_up', function() self:handle_cursor_up() end)
		end)
		if #options.timeline_mbtn_right > 0 then
			cursor:zone('secondary_down', self, function()
				self:cursor_command(options.timeline_mbtn_right)
			end)
		end
		if config.timeline_step ~= 0 then
			cursor:zone('wheel_down', self, function()
				mp.commandv('seek', -config.timeline_step, config.timeline_step_flag)
			end)
			cursor:zone('wheel_up', self, function()
				mp.commandv('seek', config.timeline_step, config.timeline_step_flag)
			end)
		end
	end

	local ass = assdraw.ass_new()
	local progress_size = math.max(self.min_progress_size, self.progress_size)
	local progress = (state.time and state.duration and state.duration > 0) and clamp(0, state.time / state.duration, 1) or 0
	local bax, bay, bbx, bby = self.ax, self.by - size - self.top_border, self.bx, self.by
	local fcy = bay + self.top_border + (size / 2)

	-- Check if minimized (mouse inactive, minimal bottom progress line)
	local is_minimized = (visibility <= 0.05 and size <= progress_size + 2)
	if is_minimized then
		self:clear_thumbnail()
		if progress_size > 0 then
			local p_ay = self.by - progress_size
			local p_by = self.by
			-- Subtle bottom track background
			ass:rect(bax, p_ay, bbx, p_by, {color = '000000', opacity = 0.35})
			-- Played progress
			ass:rect(bax, p_ay, bax + (bbx - bax) * progress, p_by, {color = 'ffffff', opacity = 0.85})
		end
		return ass
	end

	-- Text opacity rapidly drops to 0 just before it starts overflowing, or before it reaches progress_size
	local hide_text_below = math.max(self.font_size * 0.8, progress_size * 2)
	local hide_text_ramp = hide_text_below / 2
	local text_opacity = clamp(0, size - hide_text_below, hide_text_ramp) / hide_text_ramp

	local tooltip_gap = round(2 * state.scale)
	local timestamp_gap = tooltip_gap

	-- Floating track coordinates (居中悬浮细横线 + 两侧时间)
	local track_ax, track_bx, elapsed_str, dest_str = self:get_track_bounds()
	local track_width = track_bx - track_ax
	local track_h = (self.is_hovered or self.pressed) and round(6 * state.scale) or round(4 * state.scale)
	local track_radius = track_h / 2
	local knob_radius = (self.is_hovered or self.pressed) and round(8 * state.scale) or round(6.5 * state.scale)
	local knob_x = round(track_ax + track_width * progress)

	local function t2x(time)
		if not state.duration or state.duration <= 0 then return track_ax end
		return track_ax + track_width * clamp(0, time / state.duration, 1)
	end

	-- 1. Unplayed Track Background (暗部衬底 + 半透明细槽线)
	ass:rect(track_ax, fcy - track_h / 2, track_bx, fcy + track_h / 2, {
		color = '000000',
		radius = track_radius,
		opacity = 0.45 * visibility,
	})
	ass:rect(track_ax, fcy - track_h / 2, track_bx, fcy + track_h / 2, {
		color = 'ffffff',
		radius = track_radius,
		opacity = 0.28 * visibility,
	})

	-- 2. Cached / Buffered video ranges (预读缓冲半透明高亮)
	if state.uncached_ranges and options.timeline_cache and state.duration and state.duration > 0 then
		local cached_ranges = {}
		local last_end = 0
		for _, uncached in ipairs(state.uncached_ranges) do
			if uncached[1] > last_end + 0.5 then
				cached_ranges[#cached_ranges + 1] = {last_end, uncached[1]}
			end
			last_end = uncached[2]
		end
		if last_end < state.duration - 0.5 then
			cached_ranges[#cached_ranges + 1] = {last_end, state.duration}
		end

		for _, range in ipairs(cached_ranges) do
			local c_ax = math.max(track_ax, math.floor(t2x(range[1])))
			local c_bx = math.min(track_bx, math.ceil(t2x(range[2])))
			if c_bx > c_ax then
				ass:rect(c_ax, fcy - track_h / 2, c_bx, fcy + track_h / 2, {
					color = 'ffffff',
					radius = track_radius,
					opacity = 0.45 * visibility,
				})
			end
		end
	end

	-- 3. Custom chapter ranges (if any)
	for _, chapter_range in ipairs(state.chapter_ranges) do
		local rax = chapter_range.start < 0.1 and track_ax or t2x(chapter_range.start)
		local rbx = chapter_range['end'] > state.duration - 0.1 and track_bx
			or t2x(math.min(chapter_range['end'], state.duration))
		ass:rect(rax, fcy - track_h / 2, rbx, fcy + track_h / 2, {
			color = chapter_range.color,
			radius = track_radius,
			opacity = chapter_range.opacity * visibility,
		})
	end

	-- 4. Played Track Foreground (已播纯白高亮横线)
	if knob_x > track_ax then
		ass:rect(track_ax, fcy - track_h / 2, knob_x, fcy + track_h / 2, {
			color = 'ffffff',
			radius = track_radius,
			opacity = 0.95 * visibility,
		})
	end

	-- 5. Chapter Markers (章节切分微刻度)
	local hovered_chapter = nil
	if (config.opacity.chapters > 0 and #state.chapters > 0) then
		for _, chapter in ipairs(state.chapters) do
			local cx = t2x(chapter.time)
			if cx > track_ax + 3 and cx < track_bx - 3 then
				ass:rect(cx - 1, fcy - track_h / 2 - 1, cx + 1, fcy + track_h / 2 + 1, {
					color = '18181b',
					opacity = 0.85 * visibility,
				})
			end
		end

		-- Hover detection for chapter
		if self.proximity_raw < 15 then
			local closest_delta = math.huge
			for _, chapter in ipairs(state.chapters) do
				local cx = t2x(chapter.time)
				local delta = math.abs(cursor.x - cx)
				if delta <= 12 and delta < closest_delta then
					hovered_chapter, closest_delta = chapter, delta
					self.is_hovered = true
				end
			end
		end
	end

	-- 6. Progress Knob (圆球进度指示器，半径跟随悬停放大)
	ass:circle(knob_x, fcy, knob_radius, {
		color = 'ffffff',
		opacity = visibility,
		border = 1,
		border_color = '202020',
	})

	-- 7. Timestamps (左侧已播时间，右侧剩余时间带负号)
	if text_opacity > 0 and elapsed_str and dest_str then
		local margin_x = round(20 * state.scale)
		-- Elapsed time (Left)
		ass:txt(self.ax + margin_x, fcy, 4, elapsed_str, {
			font = config.font,
			size = self.font_size,
			color = 'ffffff',
			border = options.text_border * state.scale,
			border_color = '101010',
			opacity = text_opacity,
		})
		-- Remaining time (Right)
		ass:txt(self.bx - margin_x, fcy, 6, dest_str, {
			font = config.font,
			size = self.font_size,
			color = 'ffffff',
			border = options.text_border * state.scale,
			border_color = '101010',
			opacity = text_opacity,
		})
	end

	-- Hovered time and chapter
	local rendered_thumbnail = false
	if (self.proximity_raw <= 0 or self.pressed or hovered_chapter) and not Elements:v('speed', 'dragging') then
		local cursor_x = hovered_chapter and t2x(hovered_chapter.time) or cursor.x
		local hovered_seconds = hovered_chapter and hovered_chapter.time or self:get_time_at_x(cursor.x)

		-- Hover tick on track
		if cursor_x >= track_ax and cursor_x <= track_bx then
			ass:rect(cursor_x - 1, fcy - track_h / 2 - 2, cursor_x + 1, fcy + track_h / 2 + 2, {
				color = 'ffffff',
				opacity = 0.6,
			})
		end
		local tooltip_anchor = {ax = cursor_x - 1, ay = fcy - knob_radius - 4, bx = cursor_x + 1, by = fcy + knob_radius + 4}

		-- Timestamp
		local opts = {
			size = self.font_size, offset = timestamp_gap, margin = tooltip_gap, timestamp = options.time_precision > 0,
		}
		local hovered_time_human = format_time(hovered_seconds, state.duration)
		opts.width_overwrite = timestamp_width(hovered_time_human, opts)
		tooltip_anchor = ass:tooltip(tooltip_anchor, hovered_time_human, opts)

		-- Thumbnail
		if not thumbnail.disabled
			and (not self.pressed or self.pressed.distance < 5)
			and thumbnail.width ~= 0
			and thumbnail.height ~= 0
		then
			local border = math.ceil(math.max(2, state.radius / 2) * state.scale)
			local thumb_x_margin, thumb_y_margin = border + tooltip_gap + bax, border + tooltip_gap
			local thumb_width, thumb_height = thumbnail.width, thumbnail.height
			local thumb_x = round(clamp(
				thumb_x_margin,
				cursor_x - thumb_width / 2,
				display.width - thumb_width - thumb_x_margin
			))
			local thumb_y = round(tooltip_anchor.ay - thumb_y_margin - thumb_height)
			local ax, ay = (thumb_x - border), (thumb_y - border)
			local bx, by = (thumb_x + thumb_width + border), (thumb_y + thumb_height + border)
			ass:rect(ax, ay, bx, by, {
				color = bg,
				border = 1,
				opacity = {main = config.opacity.thumbnail, border = 0.08 * config.opacity.thumbnail},
				border_color = fg,
				radius = state.radius,
			})
			local thumb_seconds = (state.rebase_start_time == false and state.start_time) and
				(hovered_seconds - state.start_time) or hovered_seconds
			mp.commandv('script-message-to', 'thumbfast', 'thumb', thumb_seconds, thumb_x, thumb_y)
			self.has_thumbnail, rendered_thumbnail = true, true
			tooltip_anchor.ay = ay
		end

		-- Chapter title
		if config.opacity.chapters > 0 and #state.chapters > 0 then
			local _, chapter = itable_find(state.chapters, function(c) return hovered_seconds >= c.time end,
				#state.chapters, 1)
			if chapter and not chapter.is_end_only then
				ass:tooltip(tooltip_anchor, chapter.title_wrapped, {
					size = self.font_size,
					offset = tooltip_gap,
					responsive = false,
					bold = true,
					width_overwrite = chapter.title_wrapped_width * self.font_size,
					lines = chapter.title_lines,
					margin = tooltip_gap,
				})
			end
		end
	end

	-- Clear thumbnail
	if not rendered_thumbnail then self:clear_thumbnail() end

	return ass
end

return Timeline
