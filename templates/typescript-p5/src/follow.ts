/** A point on the canvas. */
export interface Point {
    readonly x: number;
    readonly y: number;
}

/** Returns `from` moved a `fraction` of the way towards `to`: 0 stays, 1 arrives. */
export function approach(from: Point, to: Point, fraction: number): Point {
    return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
}
