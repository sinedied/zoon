// opz estimate: disassemble an engine image from its entry points (flow-following) and write the listing, one
// instruction per line: "ADDRESS LENGTH TEXT | FLOW". Args: OUT_FILE ENTRY_HEX...
// Ghidra splits a parallel bundle into its sub-instructions; the Blackfin+ module prefixes the ones issued with the
// bundle's first with "_".
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import java.io.PrintWriter;

public class DumpListing extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        for (int k = 1; k < args.length; k++) disassemble(toAddr(Long.parseLong(args[k], 16)));
        try (PrintWriter out = new PrintWriter(args[0])) {
            InstructionIterator it = currentProgram.getListing().getInstructions(true);
            while (it.hasNext()) {
                Instruction i = it.next();
                out.println(String.format("%08x %d %s | %s", i.getAddress().getOffset(), i.getLength(), i.toString(),
                    i.getFlowType().toString()));
            }
        }
    }
}
