// Copyright 2026 The SATLOOT Authors
// Use of this source code is governed by a BSD-style license that can be
// found in kernel-development/LICENSE.

#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_H_

#include <string_view>

#include "third_party/blink/renderer/core/timezone/satloot_timezone_core.h"
#include "third_party/blink/renderer/platform/wtf/text/unicode_string.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "third_party/icu/source/i18n/unicode/timezone.h"

namespace blink::satloot {

inline String CanonicalTimeZoneFromSwitch(std::string_view wire) {
  if (wire.size() > 98)
    return String();
  const TimeZoneIdSpan id =
      ParseTimeZoneSwitch(wire.data(), static_cast<unsigned>(wire.size()));
  if (!id.data)
    return String();
  UErrorCode status = U_ZERO_ERROR;
  UBool system_id = false;
  icu::UnicodeString canonical;
  icu::TimeZone::getCanonicalID(
      icu::UnicodeString(id.data, static_cast<int32_t>(id.size), US_INV),
      canonical, system_id, status);
  // Reject unknown zones and ICU's custom GMT offset syntax. Policy uses the
  // bundled ICU IANA database, including its real historical and DST rules.
  if (U_FAILURE(status) || !system_id || canonical.isEmpty())
    return String();
  return String(unicode::ToSpan(canonical));
}

}  // namespace blink::satloot

#endif  // THIRD_PARTY_BLINK_RENDERER_CORE_TIMEZONE_SATLOOT_TIMEZONE_H_
