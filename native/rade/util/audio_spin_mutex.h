// mlr-rade arbeitet mit einem Thread, eine Sperre ist nicht nötig
#pragma once
struct audio_spin_mutex { void lock() noexcept {} void unlock() noexcept {} };
