export type RoomView = { chatOpen: boolean; theater: boolean };
export type RoomViewAction = 'toggle-chat' | 'toggle-focus';

export const initialRoomView: RoomView = { chatOpen: true, theater: false };

// View changes are local presentation only. Restoring focus mode keeps the previous chat choice.
export function roomViewReducer(state: RoomView, action: RoomViewAction): RoomView {
  if (action === 'toggle-focus') return { ...state, theater: !state.theater };
  if (state.theater) return { chatOpen: true, theater: false };
  return { ...state, chatOpen: !state.chatOpen };
}
