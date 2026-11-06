/* Requests more than the largest pool (FX1, tape: 2 MB): no track can serve it (opzsim warning, --werror exit 4). */
#define FX_MEM_REQUEST (OPZ_FX1_POOL_BYTES + 1)
#include "fx_passthrough.c"
