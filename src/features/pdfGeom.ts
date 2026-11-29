export { getSegment, segmentCount } from '../core/geometry/path';
import { isLineLike, type Cubic } from '../core/geometry/bezier';
export const isLineLikeSeg = (c: Cubic): boolean => isLineLike(c);
