// Copyright 2026 The SATLOOT Authors
// Use of this source code is governed by a BSD-style license that can be
// found in kernel-development/LICENSE.

#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_CORE_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_CORE_H_

namespace blink::satloot {

struct TimeZoneIdSpan {
  const char* data = nullptr;
  unsigned size = 0;
};

// This validates only the bounded, versioned wire syntax. ICU must additionally
// recognize the result as a system (IANA) zone; a syntactically valid name alone
// must never be accepted as an applied timezone policy.
constexpr TimeZoneIdSpan ParseTimeZoneSwitch(const char* value, unsigned size) {
  if (!value || size < 3 || size > 98 || value[0] != '1' || value[1] != ',')
    return {};
  if (value[2] == '/' || value[size - 1] == '/')
    return {};
  for (unsigned i = 2; i < size; ++i) {
    const char c = value[i];
    if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
          (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '+' ||
          c == '/'))
      return {};
    if (c == '/' && value[i - 1] == '/')
      return {};
  }
  return {value + 2, size - 2};
}

}  // namespace blink::satloot

#endif  // THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_CORE_H_
