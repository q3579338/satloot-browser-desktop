// Copyright 2026 The SATLOOT Authors
// Use of this source code is governed by a BSD-style license that can be
// found in kernel-development/LICENSE.

#include "third_party/blink/renderer/core/timezone/satloot_timezone.h"

#include "testing/gtest/include/gtest/gtest.h"

namespace blink::satloot {

TEST(SatlootTimeZoneTest, ValidatesAgainstBundledIcuSystemZoneDatabase) {
  EXPECT_EQ(CanonicalTimeZoneFromSwitch("1,Asia/Shanghai"), "Asia/Shanghai");
  EXPECT_EQ(CanonicalTimeZoneFromSwitch("1,America/New_York"),
            "America/New_York");
  EXPECT_EQ(CanonicalTimeZoneFromSwitch("1,UTC"), "Etc/UTC");
  EXPECT_EQ(CanonicalTimeZoneFromSwitch("1,US/Eastern"), "America/New_York");
}

TEST(SatlootTimeZoneTest, RejectsUnknownOrCustomZonesAndMalformedWire) {
  for (const char* wire : {"", "Asia/Shanghai", "2,Asia/Shanghai",
                           "1,Mars/Olympus", "1,Etc/Unknown", "1,GMT+05:30",
                           "1,GMT+0530", "1,../Asia/Shanghai",
                           "1,Asia/Shanghai,--no-sandbox", "1,Asia//Shanghai"}) {
    EXPECT_TRUE(CanonicalTimeZoneFromSwitch(wire).empty()) << wire;
  }
}

}  // namespace blink::satloot
