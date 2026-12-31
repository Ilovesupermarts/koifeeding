/** What the window in winter lets hear; `at`: how far across the pane (0 left .. 1 right). `PondAudio` makes the sounds. */
export interface PaneSounds {
  /** A hard grain hits the glass. */
  glassTick(at: number, strength: number): void;
  /** An icicle snaps; `size`: 0 a thin one .. 1 the longest. */
  iceCrack(at: number, size: number): void;
  /** Snow comes loose and slides down the glass. */
  snowSlide(at: number, seconds: number): void;
  /** Something soft and heavy lands in the snow. */
  snowThump(at: number, strength: number): void;
  /** Called while fingers move on the glass: how fast (mm/s), and how much water is under them (0 clean .. 1). */
  glassRub(at: number, speed: number, wet: number): void;
  /** Called while a finger brushes snow off: how fast it goes (mm/s), and how much snow comes off (0..1). */
  snowBrush(at: number, speed: number, amount: number): void;
  /** Somebody breathes on the glass (called while it lasts). */
  glassBreath(at: number): void;
}
