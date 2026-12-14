// Copyright 2026 The SATLOOT Authors
// Use of this source code is governed by a BSD-style license that can be
// found in kernel-development/LICENSE.

#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_CORE_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_CORE_H_

// Deliberately dependency-free so the parser and invariants can be checked by
// a C++ compiler frontend without first downloading the entire Chromium tree.
namespace blink::satloot {

struct DeviceCaps {
  bool valid = false;
  unsigned cores = 0;
  unsigned memory_gib = 0;
};

// Wire format: version,core_cap,memory_gib_cap. Zero means native. Malformed,
// noncanonical or future versions disable the whole policy, never a subset.
// Windows Chromium 156's native memory buckets are 2, 4, 8, 16 and 32 GiB.
constexpr DeviceCaps ParseDeviceCaps(const char* text, unsigned length) {
  if (!text || length < 5 || length > 16)
    return {};
  unsigned fields[3] = {0, 0, 0};
  unsigned field = 0;
  unsigned digits = 0;
  bool leading_zero = false;
  for (unsigned i = 0; i < length; ++i) {
    const char value = text[i];
    if (value == ',') {
      if (!digits || field >= 2)
        return {};
      ++field;
      digits = 0;
      leading_zero = false;
      continue;
    }
    if (value < '0' || value > '9' || (digits && leading_zero))
      return {};
    leading_zero = digits == 0 && value == '0';
    fields[field] = fields[field] * 10 + static_cast<unsigned>(value - '0');
    if (fields[field] > 128)
      return {};
    ++digits;
  }
  if (field != 2 || !digits || fields[0] != 1)
    return {};
  const unsigned memory = fields[2];
  if (memory != 0 && memory != 2 && memory != 4 && memory != 8 &&
      memory != 16 && memory != 32)
    return {};
  return {true, fields[1], memory};
}

// This is a disclosure cap, not a fabricated hardware promise. Moving a
// profile to a weaker host never makes it claim more resources than the host.
constexpr unsigned ApplyCoreCap(unsigned native_value, DeviceCaps policy) {
  return policy.valid && policy.cores && policy.cores < native_value
             ? policy.cores
             : native_value;
}

constexpr float ApplyMemoryCap(float native_value, DeviceCaps policy) {
  return policy.valid && policy.memory_gib && policy.memory_gib < native_value
             ? static_cast<float>(policy.memory_gib)
             : native_value;
}

}  // namespace blink::satloot

#endif  // THIRD_PARTY_BLINK_RENDERER_CORE_FRAME_SATLOOT_DEVICE_CAPS_CORE_H_
