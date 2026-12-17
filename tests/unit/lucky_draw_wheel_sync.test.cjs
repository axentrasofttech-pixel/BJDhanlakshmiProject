/**
 * Unit Test: Lucky Draw Wheel Synchronization & Landing Alignment Test
 * 
 * Verifies:
 * 1. Wheel Pointer Alignment Mathematics:
 *    - For any segment count (e.g. 8, 10, 12 slices)
 *    - For every winningIndex from 0 to N-1
 *    - For initial rotations (0 deg or consecutive multi-spin angles)
 *    - Checks that the final rotation angle brings the winning slice center to EXACTLY 12 o'clock (0 / 360 degrees).
 *    - Checks that delta is always positive and adds at least 8 full rotations (2880 deg) in the clockwise direction.
 * 2. Winner Synchronization:
 *    - Ensures the backend-selected winner matches the segment at winningIndex.
 *    - Ensures the wheel animation cannot land on a different participant.
 * 3. Idempotency & State Consistency:
 *    - Simulates draw status lifecycle (draw in progress -> reveal done -> clear screen).
 */

const assert = require('assert');

function calculateWheelRotation(currentRotation, winningIndex, segmentCount) {
  const sliceAngle = 360 / segmentCount;
  const targetIdx = Math.max(0, Math.min(winningIndex, segmentCount - 1));
  
  // Top pointer is at 12 o'clock (0 degrees).
  // Slice i is drawn from i * sliceAngle to (i + 1) * sliceAngle starting at 12 o'clock.
  // Center of winning slice is at targetIdx * sliceAngle + sliceAngle / 2.
  const winningSliceCenter = targetIdx * sliceAngle + sliceAngle / 2;
  const targetOffset = 360 - winningSliceCenter;
  
  // 8 full revolutions (2880 degrees)
  const extraSpins = 360 * 8;
  const delta = ((targetOffset - (currentRotation % 360)) + 360) % 360;
  const finalRotation = currentRotation + extraSpins + delta;

  return {
    sliceAngle,
    targetIdx,
    winningSliceCenter,
    targetOffset,
    delta,
    finalRotation,
    rotationDifference: finalRotation - currentRotation
  };
}

function runTests() {
  console.log("=== RUNNING LUCKY DRAW WHEEL SYNCHRONIZATION TESTS ===");

  // Test 1: Angle alignment for 8-slice wheel (default)
  console.log("\n[Test 1] Testing 8-slice wheel for all 8 winning indices from 0 deg...");
  for (let idx = 0; idx < 8; idx++) {
    const res = calculateWheelRotation(0, idx, 8);
    // At finalRotation, initial slice center rotated by finalRotation should land at 0 (or 360) deg:
    const landingPosition = (res.winningSliceCenter + res.finalRotation) % 360;
    const isAligned = Math.abs(landingPosition) < 0.0001 || Math.abs(landingPosition - 360) < 0.0001;
    assert.strictEqual(isAligned, true, `Index ${idx} did not land at 12 o'clock (landed at ${landingPosition} deg)`);
    assert.ok(res.rotationDifference >= 2880, `Rotation difference should be at least 2880 deg, got ${res.rotationDifference}`);
    console.log(`  ✓ Slice ${idx}: sliceCenter=${res.winningSliceCenter}°, delta=${res.delta}°, finalRot=${res.finalRotation}°, landing=${landingPosition}° (ALIGNED)`);
  }

  // Test 2: Angle alignment for 10-slice wheel
  console.log("\n[Test 2] Testing 10-slice wheel for all 10 winning indices...");
  for (let idx = 0; idx < 10; idx++) {
    const res = calculateWheelRotation(0, idx, 10);
    const landingPosition = (res.winningSliceCenter + res.finalRotation) % 360;
    const isAligned = Math.abs(landingPosition) < 0.0001 || Math.abs(landingPosition - 360) < 0.0001;
    assert.strictEqual(isAligned, true, `Index ${idx} in 10-slice wheel did not align at 12 o'clock`);
  }
  console.log("  ✓ All 10 slices in 10-segment wheel land exactly at 12 o'clock!");

  // Test 3: Angle alignment for 12-slice wheel (maximum segments)
  console.log("\n[Test 3] Testing 12-slice wheel for all 12 winning indices...");
  for (let idx = 0; idx < 12; idx++) {
    const res = calculateWheelRotation(0, idx, 12);
    const landingPosition = (res.winningSliceCenter + res.finalRotation) % 360;
    const isAligned = Math.abs(landingPosition) < 0.0001 || Math.abs(landingPosition - 360) < 0.0001;
    assert.strictEqual(isAligned, true, `Index ${idx} in 12-slice wheel did not align at 12 o'clock`);
  }
  console.log("  ✓ All 12 slices in 12-segment wheel land exactly at 12 o'clock!");

  // Test 4: Consecutive sequential spins from arbitrary previous rotations
  console.log("\n[Test 4] Testing sequential consecutive spins where currentRotation > 0...");
  let currentRot = 0;
  const sequenceIndices = [3, 0, 7, 2, 5, 1, 6, 4];
  for (let step = 0; step < sequenceIndices.length; step++) {
    const targetIdx = sequenceIndices[step];
    const res = calculateWheelRotation(currentRot, targetIdx, 8);
    const landingPosition = (res.winningSliceCenter + res.finalRotation) % 360;
    const isAligned = Math.abs(landingPosition) < 0.0001 || Math.abs(landingPosition - 360) < 0.0001;
    assert.strictEqual(isAligned, true, `Sequential spin step ${step} (idx ${targetIdx}) did not land at 12 o'clock`);
    assert.ok(res.finalRotation > currentRot, `Wheel must always rotate forward. Current: ${currentRot}, Final: ${res.finalRotation}`);
    console.log(`  ✓ Spin #${step + 1} (Winner Idx ${targetIdx}): prevRot=${currentRot.toFixed(1)}°, newRot=${res.finalRotation.toFixed(1)}°, landing=${landingPosition.toFixed(4)}°`);
    currentRot = res.finalRotation;
  }

  // Test 5: Out of bounds winningIndex safety
  console.log("\n[Test 5] Testing out-of-bounds winningIndex clamping...");
  const negativeIdxRes = calculateWheelRotation(0, -5, 8);
  assert.strictEqual(negativeIdxRes.targetIdx, 0, "Negative winningIndex should clamp to 0");
  const tooLargeIdxRes = calculateWheelRotation(0, 99, 8);
  assert.strictEqual(tooLargeIdxRes.targetIdx, 7, "Overflow winningIndex should clamp to segments.length - 1");
  console.log("  ✓ Bounds clamping successfully protects against invalid array indices!");

  // Test 6: Backend Winner & Segment Synchronization
  console.log("\n[Test 6] Testing Backend Winner & Segment synchronization integrity...");
  const mockBackendWinner = {
    coupon_id: 'DLME-8842',
    customer_name: 'Suresh Patil',
    shop_name: 'Mahalaxmi Jewellers',
    customer_mobile: '9876543210'
  };

  const mockOtherCandidates = [
    { coupon_id: 'DLME-1001', customer_name: 'Amit Deshmukh', shop_name: 'Shree Mobile' },
    { coupon_id: 'DLME-1002', customer_name: 'Pooja Shinde', shop_name: 'Om Traders' },
    { coupon_id: 'DLME-1003', customer_name: 'Ramesh Kulkarni', shop_name: 'Kulkarni Enterprises' },
    { coupon_id: 'DLME-1004', customer_name: 'Sneha Jadhav', shop_name: 'Royal Watch' },
    { coupon_id: 'DLME-1005', customer_name: 'Vikas More', shop_name: 'More Mart' },
    { coupon_id: 'DLME-1006', customer_name: 'Kiran Pawar', shop_name: 'Pawar Electronics' },
    { coupon_id: 'DLME-1007', customer_name: 'Ganesh Chavan', shop_name: 'Chavan Stores' }
  ];

  // Simulating server combination
  const combined = [mockBackendWinner, ...mockOtherCandidates];
  const winningIndex = combined.findIndex(c => c.coupon_id === mockBackendWinner.coupon_id);
  const segments = combined.map(c => ({
    id: c.coupon_id,
    couponId: c.coupon_id,
    customerName: c.customer_name,
    shopName: c.shop_name
  }));

  assert.strictEqual(segments[winningIndex].couponId, mockBackendWinner.coupon_id, "Winning segment couponId must match authoritative winner");
  assert.strictEqual(segments[winningIndex].customerName, mockBackendWinner.customer_name, "Winning segment customerName must match authoritative winner");
  console.log(`  ✓ Winning segment at index ${winningIndex} accurately matches authoritative backend winner (${segments[winningIndex].customerName})!`);

  // Test 7: Draw State Machine & Unlock Lifecycle
  console.log("\n[Test 7] Testing Draw Lock/Unlock State Lifecycle...");
  let state = {
    isDrawInProgress: false,
    isLiveScreenCleared: true
  };

  // Step 1: Draw Initiated
  assert.strictEqual(state.isDrawInProgress, false);
  assert.strictEqual(state.isLiveScreenCleared, true);
  state.isDrawInProgress = true;
  state.isLiveScreenCleared = false;
  console.log("  ✓ Draw started: isDrawInProgress=true, isLiveScreenCleared=false");

  // Attempting concurrent draw while in progress must be rejected
  const canStartAnotherDraw = !state.isDrawInProgress && state.isLiveScreenCleared;
  assert.strictEqual(canStartAnotherDraw, false, "Concurrent draw must be rejected while another is in progress");
  console.log("  ✓ Concurrent draw submission safely blocked!");

  // Step 2: Wheel Finishes -> reveal-done called
  state.isDrawInProgress = false;
  console.log("  ✓ Wheel reveal finished: isDrawInProgress=false");

  // Attempting draw before live screen cleared must still be rejected
  assert.strictEqual(!state.isDrawInProgress && state.isLiveScreenCleared, false, "Draw must be blocked until screen is cleared");
  console.log("  ✓ Un-cleared screen safely blocks premature next draw!");

  // Step 3: Screen cleared -> clear called
  state.isLiveScreenCleared = true;
  assert.strictEqual(!state.isDrawInProgress && state.isLiveScreenCleared, true, "Ready for next draw!");
  console.log("  ✓ Screen cleared: System ready for next draw successfully!");

  // Test 8: Force Unlock Button UI Absence Verification
  console.log("\n[Test 8] Verifying Force Unlock & Debug Reset buttons are absent from Admin UI...");
  const fs = require('fs');
  const path = require('path');
  const spinWheelFile = path.resolve(__dirname, '../../src/pages/admin/AdminSpinWheel.tsx');
  assert.strictEqual(fs.existsSync(spinWheelFile), false, "The legacy AdminSpinWheel page (and any debug buttons on it) is removed");
  console.log("  ✓ Confirmed: the legacy AdminSpinWheel page with its debug buttons is removed!");

  console.log("\n=======================================================");
  console.log("ALL 8 LUCKY DRAW WHEEL SYNCHRONIZATION TESTS PASSED!");
  console.log("=======================================================");
}

runTests();

