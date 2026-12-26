/**
 * The bottom dock's tabs, in the order the dock and the Window menu list them:
 * the project window (every asset, resource and scene: each kind is found,
 * made and opened there), the Console, Problems, the Profiler, and Studio while
 * a Thirdlight Studio is set up. Items open in the editor window, project
 * settings in the Project Settings window, scene tools float over the Scene
 * view, and what is chosen shows in the Inspector.
 */
export type BottomTab = 'assets' | 'console' | 'problems' | 'profiler' | 'studio';

const BOTTOM_TABS: ReadonlyArray<{ id: BottomTab; label: string }> = [
  { id: 'assets', label: 'Project' },
  // Play script logs and errors at their source locations.
  { id: 'console', label: 'Console' },
  { id: 'problems', label: 'Problems' },
  // The running Play's frame profile: every thread's time a frame against the budget, long frames, captures.
  { id: 'profiler', label: 'Profiler' },
  // What came from Thirdlight Studio, and what is out of date.
  { id: 'studio', label: 'Studio' },
];

/** The tabs there are now (`studio`: a Thirdlight Studio is set up). */
export const bottomTabs = (studio: boolean): typeof BOTTOM_TABS => (studio ? BOTTOM_TABS : BOTTOM_TABS.filter((t) => t.id !== 'studio'));
