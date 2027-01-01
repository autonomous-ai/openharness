// What a desk sounds like to the Pro's microphone, made here: its room, somebody who speaks, knocks and keys. 16 kHz.
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stdint.h>

enum { FS = 16000, BLOCK = 160 };
static uint32_t desk_seed = 11;
static double desk_noise(void)   // about normal, deviation 1
{
    double sum = 0;
    for (int i = 0; i < 12; i++) { desk_seed = desk_seed * 1103515245u + 12345u; sum += (desk_seed >> 8) / 16777216.0; }
    return sum - 6;
}
static double desk_room(int t)   // of rms 1; most of an office is low
{
    static double rumble;
    rumble = rumble * .97 + desk_noise() * .24;
    return (.5 * desk_noise() + .6 * rumble + .4 * sin(6.2832 * 50 * t / FS)) / 1.02;
}
static double desk_voice(int t)   // t samples into the words: four syllables a second, silent between them
{
    const double s = (double)t / FS, syllable = .5 - .5 * cos(6.2832 * 4 * s), pitch = 140 * s - .8 * cos(6.2832 * 1.3 * s);
    return (sin(6.2832 * pitch) + .7 * sin(6.2832 * 3 * pitch + 1) + .5 * sin(6.2832 * 9 * pitch) + .3 * desk_noise()) * syllable * 1.3;
}
static double desk_tone(double hz)   // a tone of so many hertz just now, and what rings with it
{
    static double turns;
    turns += hz / FS;
    return .9 * sin(6.2832 * turns) + .7 * sin(6.2832 * 2 * turns + 1) + .5 * sin(6.2832 * 3 * turns + 2) + .3 * desk_noise();
}
static double desk_talk(int t)   // of rms 1: who speaks holds no tone: up and down by a seventh, nearly twice a second
{
    const double s = (double)t / FS;
    return desk_tone(150 + 22 * sin(6.2832 * 1.7 * s)) * (1 - cos(6.2832 * 4 * s)) * .88;
}
static double desk_knock(int t, int ms)   // t samples after it: a damped ring of 1 at its loudest
{
    const double s = (double)t / FS;
    return t < 0 || t > ms * 16 ? 0 : exp(-5000 * s / ms) * (.6 * sin(6.2832 * 230 * s) + .4 * desk_noise());
}
static double desk_keys(int t)   // somebody types: six clicks a second, of 25 ms
{
    return desk_knock(t % (FS / 6), 25);
}
static int16_t desk_sample(double x) { return (int16_t)(x > 32767 ? 32767 : x < -32768 ? -32768 : x); }
