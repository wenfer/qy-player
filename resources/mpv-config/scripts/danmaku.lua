-- danmaku.lua: Lua 5.1/5.2 compatible libass OSD overlay danmaku renderer
-- Renders pre-compiled ASS events via mp.create_osd_overlay("ass-events"),
-- never occupying sid or secondary-sid so primary + dual subtitle + danmaku coexist.

if type(mp.create_osd_overlay) ~= "function" then
  return
end

local overlay = mp.create_osd_overlay("ass-events")
overlay.res_x = 1920
overlay.res_y = 1080

local events = {}
local enabled = true
local paused = false
local overlay_shown = false
local last_data = ""
local max_duration = 20
local MAX_VISIBLE = 150

local function clear_overlay()
  if overlay_shown then
    overlay:remove()
    overlay_shown = false
    last_data = ""
  end
end

local function load_tsv(file_path)
  events = {}
  max_duration = 20
  if not file_path or file_path == "" then
    clear_overlay()
    return
  end
  local f = io.open(file_path, "r")
  if not f then
    return
  end
  for line in f:lines() do
    local s, e, kind, x1, x2, y, prefix, text = line:match(
      "^([^\t]+)\t([^\t]+)\t([SF])\t([^\t]+)\t([^\t]+)\t([^\t]+)\t([^\t]*)\t(.*)$"
    )
    if s and e and kind then
      local start_sec = tonumber(s)
      local end_sec = tonumber(e)
      if start_sec and end_sec then
        local dur = end_sec - start_sec
        if dur > max_duration then
          max_duration = dur
        end
        if kind == "S" then
          events[#events + 1] = {
            s = start_sec,
            e = end_sec,
            mode = "S",
            x1 = tonumber(x1) or 1920,
            x2 = tonumber(x2) or 0,
            y = tonumber(y) or 18,
            prefix = prefix or "",
            text = text or "",
          }
        else
          events[#events + 1] = {
            s = start_sec,
            e = end_sec,
            mode = "F",
            ass = prefix or "",
          }
        end
      end
    else
      -- 向后兼容旧 3 列格式: s \t e \t ass
      local s3, e3, ass3 = line:match("^([^\t]+)\t([^\t]+)\t(.+)$")
      if s3 and e3 and ass3 then
        local start_sec = tonumber(s3)
        local end_sec = tonumber(e3)
        if start_sec and end_sec then
          local dur = end_sec - start_sec
          if dur > max_duration then
            max_duration = dur
          end
          events[#events + 1] = { s = start_sec, e = end_sec, mode = "F", ass = ass3 }
        end
      end
    end
  end
  f:close()
end

local function lower_bound(t)
  local lo = 1
  local hi = #events
  local ans = hi + 1
  while lo <= hi do
    local mid = math.floor((lo + hi) / 2)
    if events[mid].s >= t then
      ans = mid
      hi = mid - 1
    else
      lo = mid + 1
    end
  end
  return ans
end

local function format_event(ev, pos)
  if ev.mode == "S" then
    local dur = ev.e - ev.s
    local frac = 0
    if dur > 0 then
      frac = (pos - ev.s) / dur
      if frac < 0 then
        frac = 0
      elseif frac > 1 then
        frac = 1
      end
    end
    local x = math.floor(ev.x1 + (ev.x2 - ev.x1) * frac + 0.5)
    return string.format("{%s\\pos(%d,%d)}%s", ev.prefix, x, ev.y, ev.text)
  end
  return ev.ass
end

local function render_frame()
  if not enabled or #events == 0 then
    clear_overlay()
    return
  end
  local pos = mp.get_property_number("time-pos", nil)
  if not pos then
    return
  end
  local start_idx = lower_bound(pos - max_duration - 1)
  local active = {}
  for i = start_idx, #events do
    local ev = events[i]
    if ev.s > pos then
      break
    end
    if ev.e >= pos then
      active[#active + 1] = ev
    end
  end
  local count = #active
  if count == 0 then
    clear_overlay()
    return
  end
  local lines = {}
  if count <= MAX_VISIBLE then
    for i = 1, count do
      lines[#lines + 1] = format_event(active[i], pos)
    end
  else
    for k = 0, MAX_VISIBLE - 1 do
      local idx = 1 + math.floor(k * (count - 1) / (MAX_VISIBLE - 1))
      lines[#lines + 1] = format_event(active[idx], pos)
    end
  end
  local payload = table.concat(lines, "\n")
  if payload ~= last_data or not overlay_shown then
    last_data = payload
    overlay.data = payload
    overlay:update()
    overlay_shown = true
  end
end

local render_timer = mp.add_periodic_timer(0.04, render_frame)
render_timer:stop()

local function sync_timer()
  if enabled and not paused and #events > 0 then
    render_timer:resume()
  else
    render_timer:stop()
  end
end

mp.observe_property("pause", "bool", function(_, val)
  paused = (val == true)
  sync_timer()
  if not paused and enabled and #events > 0 then
    render_frame()
  end
end)

mp.register_event("seek", function()
  if enabled and #events > 0 then
    render_frame()
  end
end)

mp.register_script_message("qy-danmaku-load", function(tsv_path)
  load_tsv(tsv_path)
  sync_timer()
  render_frame()
end)

mp.register_script_message("qy-danmaku-clear", function()
  events = {}
  sync_timer()
  clear_overlay()
end)

mp.register_script_message("qy-danmaku-enable", function(flag)
  enabled = (flag == "1" or flag == "true")
  sync_timer()
  if not enabled then
    clear_overlay()
  else
    render_frame()
  end
end)

mp.register_event("end-file", function()
  events = {}
  sync_timer()
  clear_overlay()
end)
