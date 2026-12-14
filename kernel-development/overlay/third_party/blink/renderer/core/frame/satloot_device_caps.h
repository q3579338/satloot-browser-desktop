// Copyright 2026 The SATLOOT Authors
// Use of this source code is governed by a BSD-style license that can be
// found in kernel-development/LICENSE.

#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_H_

#include <string>

#include "base/command_line.h"
#include "third_party/blink/public/common/switches.h"
#include "third_party/blink/renderer/core/frame/satloot_device_caps_core.h"

namespace blink::satloot {

// A SATLOOT kernel instance owns exactly one user-data-dir and one immutable
// policy. Window and all WorkerNavigator instances in this renderer read the
// same C++ value. No JavaScript properties, descriptors or native strings are
// replaced. This is intentionally not a runtime-editable emulation setting.
inline DeviceCaps RendererDeviceCaps() {
  static const DeviceCaps policy = [] {
    const std::string value =
        base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(
            switches::kSatlootDeviceCaps);
    if (value.size() > 16)
      return DeviceCaps{};
    return ParseDeviceCaps(value.data(), static_cast<unsigned>(value.size()));
  }();
  return policy;
}

}  // namespace blink::satloot

#endif  // THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_H_
