/**
 * How drops, their trails and the ice add up in the drop map: each has a field that fades out at
 * REACH times its radius; its outline is where the sum of the fields is EDGE. Its dome of water ends
 * at DOME times its radius: beyond every pixel its outline can reach.
 */
export const REACH = 1.5;
export const EDGE = (1 - 1 / REACH ** 2) ** 2;
export const DOME = 1.2;
