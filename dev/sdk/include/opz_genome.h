/*
 * opz_genome.h — a genome engine's DNA: 32 bytes that differ on every OP-Z, so each unit plays its own sound.
 *
 * Include it in one .c file of the engine, after defining its reference genome, and set "genome": true in plug.json:
 *
 *     #define OPZ_GENOME_REFERENCE 0x3a, 0x91, ...   (32 byte values: the specimen the sim, goldens and catalog play)
 *     #include "opz_genome.h"
 *
 * It lays out one block in the engine: the marker "ZDNA", a format byte, 3 zero bytes, then the 32 bytes. The install
 * (packages/core engine/genome.ts) rewrites them with the OP-Z's own genome, a SHA-256 of its serial number: the OS
 * loader checks only the LDR headers. The lab and the app's player write other specimens (ws_genome), opzsim takes
 * --genome HEX or a scenario's `genome HEX` line, and opz cycles / crashcheck --genomes N rewrite the bench's image.
 *
 * Read the genome in initModule, once, and derive everything from it there (the OS calls initModule at load, before
 * any render). Never read it per block: it is the same on every call, and on the device a const in the slot.
 *
 * The mapping from a genome to a sound is a promise to every unit's owner: once an engine is released, a change to
 * it changes every OP-Z's instrument. Change it only as a deliberate new design, noted in the engine's CHANGELOG.
 *
 * GPL-3.0-or-later licence.
 */
#ifndef OPZ_GENOME_H
#define OPZ_GENOME_H

#include <stdint.h>

#define OPZ_GENOME_BYTES  32
#define OPZ_GENOME_FORMAT 1 /* packages/core GENOME_FORMAT */

typedef struct OpzGenomeBlock {
    uint8_t marker[4]; /* "ZDNA" */
    uint8_t format;
    uint8_t pad[3];
    uint8_t bytes[OPZ_GENOME_BYTES];
} OpzGenomeBlock;

#ifndef OPZ_GENOME_REFERENCE
#error "define OPZ_GENOME_REFERENCE (32 byte values, the reference genome) before including opz_genome.h"
#endif

/* A const in the slot on the device. Writable in the simulator and the lab, which write a specimen into it before
 * initModule. volatile: the compiler never folds the reference into the code, so the install's bytes are the ones
 * read. */
#ifdef __bfin__
#define OPZ_GENOME_CONST const
#else
#define OPZ_GENOME_CONST
#endif

__attribute__((used, aligned(4))) OPZ_GENOME_CONST volatile OpzGenomeBlock opz_genome = {
    { 'Z', 'D', 'N', 'A' }, OPZ_GENOME_FORMAT, { 0, 0, 0 }, { OPZ_GENOME_REFERENCE }
};

/* Byte i (0-31) of the genome. */
#define opz_genome_byte(i) ((uint32_t)opz_genome.bytes[(i)])

#endif /* OPZ_GENOME_H */
