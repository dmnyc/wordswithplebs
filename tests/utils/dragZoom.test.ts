import { describe, expect, it, vi } from "vitest";
import {
  EDGE,
  aimDragZoom,
  edgeVelocity,
  endDragZoom,
  notifyBoardMoved,
  registerBoardDragZoom,
  startDragZoom,
} from "../../src/utils/dragZoom";
import { liftAt } from "../../src/utils/touchDrag";

describe("liftAt", () => {
  it("aims at every point down to the rack, never moving backward", () => {
    const rackTop = 600;
    let last = -Infinity;
    for (let y = 400; y <= rackTop; y++) {
      const aim = y - liftAt(y, rackTop);
      expect(aim).toBeGreaterThan(last);
      last = aim;
    }
    expect(last).toBe(rackTop - 8);
    expect(liftAt(400, rackTop)).toBe(40);
    expect(liftAt(400, null)).toBe(40);
  });
});

describe("dragZoom", () => {
  it("slides toward the held edge and rests in the middle", () => {
    expect(edgeVelocity(175, 350)).toBe(0);
    expect(edgeVelocity(EDGE, 350)).toBe(0);
    expect(edgeVelocity(5, 350)).toBeGreaterThan(0);
    expect(edgeVelocity(345, 350)).toBeLessThan(0);
    // Past the edge is no faster than at it.
    expect(edgeVelocity(-50, 350)).toBe(edgeVelocity(0, 350));
  });

  it("sends aim, leave and end to the board, and stops telling a finished drag", () => {
    const board = { aim: vi.fn(), leave: vi.fn(), end: vi.fn() };
    const moved = vi.fn();
    const unregister = registerBoardDragZoom(board);
    startDragZoom(moved);
    aimDragZoom(10, 20, true);
    aimDragZoom(10, 400, false);
    notifyBoardMoved();
    endDragZoom();
    notifyBoardMoved();
    expect(board.aim).toHaveBeenCalledOnce();
    expect(board.aim).toHaveBeenCalledWith(10, 20);
    expect(board.leave).toHaveBeenCalledOnce();
    expect(board.end).toHaveBeenCalledOnce();
    expect(moved).toHaveBeenCalledOnce();
    unregister();
    aimDragZoom(1, 1, true);
    expect(board.aim).toHaveBeenCalledOnce();
  });
});
