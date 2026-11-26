-- hold-speed.lua: Lua 5.1/5.2 compatible
-- Tap Right arrow (<250ms): seek +5s
-- Hold Right arrow (>=250ms): boost to 2.0x speed, release restores previous speed accurately.

local HOLD_DELAY_SEC = 0.25
local BOOST_SPEED = 2.0

local hold_timer = nil
local active_2x = false
local prev_speed = 1.0

local function cancel_timer()
  if hold_timer ~= nil then
    hold_timer:kill()
    hold_timer = nil
  end
end

local function restore_speed(should_osd)
  cancel_timer()
  if active_2x then
    active_2x = false
    mp.set_property_number("speed", prev_speed)
    if should_osd then
      mp.osd_message(string.format("恢复 %.2gx 倍速", prev_speed), 1200)
    end
    return true
  end
  return false
end

local function on_right_key(evt)
  if evt.event == "down" then
    cancel_timer()
    active_2x = false
    local cur = mp.get_property_number("speed", 1.0)
    if cur ~= nil and cur > 0 then
      prev_speed = cur
    else
      prev_speed = 1.0
    end
    hold_timer = mp.add_timeout(HOLD_DELAY_SEC, function()
      active_2x = true
      mp.set_property_number("speed", BOOST_SPEED)
      mp.osd_message("▶▶ 长按 2.0x 倍速", 60)
    end)
  elseif evt.event == "up" or evt.event == "canceled" then
    local was_active = restore_speed(true)
    if not was_active and evt.event == "up" then
      mp.commandv("seek", "5")
    end
  end
end

mp.add_forced_key_binding("RIGHT", "qy-hold-speed", on_right_key, { complex = true })
mp.register_event("end-file", function()
  restore_speed(false)
end)
