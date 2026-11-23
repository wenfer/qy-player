import { create } from 'zustand';

interface PlayerState {
  isPlaying: boolean;
  currentTime: number;
}

interface PlayerStore extends PlayerState {
  setPlaying: (playing: boolean) => void;
  setCurrentTime: (time: number) => void;
}

export const usePlayerStore = create<PlayerStore>((set) => ({
  isPlaying: false,
  currentTime: 0,

  setPlaying: (playing) => set({ isPlaying: playing }),
  setCurrentTime: (time) => set({ currentTime: time }),
}));
