import Lean
import ModelIntelTables

/-!
  Environment metaprogram auditing ALL declarations across ALL `.lean` modules
  under `formal/lean` for non-standard axioms (rejecting `sorryAx`,
  `Lean.ofReduceBool`, `Lean.trustCompiler`, and any user-declared `axiom`).

  Runs directly under `lake env lean AxiomAudit.lean`.
-/

open Lean

private def allowedAxioms : Array Name :=
  #[``propext, ``Classical.choice, ``Quot.sound]

private def isCompilerIrHelper (n : Name) : Bool :=
  match n with
  | .str _ s => s == "_cstage1" || s == "_cstage2" || s == "_boxed" || s == "_rarg"
  | _ => false

private partial def collectLeanFiles (dir : System.FilePath) : IO (Array System.FilePath) := do
  let mut acc : Array System.FilePath := #[]
  for entry in (← dir.readDir) do
    let name := entry.fileName
    if name == ".lake" || name == "build" then
      continue
    let path := entry.path
    if ← path.isDir then
      let sub ← collectLeanFiles path
      acc := acc ++ sub
    else if path.extension == some "lean" && name != "AxiomAudit.lean" && name != "lakefile.lean" then
      acc := acc.push path
  return acc

private def filePathToModuleName (root : System.FilePath) (file : System.FilePath) : Name :=
  let rootStr := root.toString
  let fileStr := file.toString
  let rel :=
    if fileStr.startsWith (rootStr ++ "/") then
      fileStr.drop (rootStr.length + 1)
    else
      fileStr
  let withoutExt :=
    if rel.endsWith ".lean" then
      rel.dropRight 5
    else
      rel
  let parts := withoutExt.splitOn "/"
  parts.foldl (fun acc seg => Name.str acc seg) Name.anonymous

private partial def auditSyntaxTree (file : System.FilePath) (stx : Syntax) (acc : Array String) : Array String :=
  let k := stx.getKind.toString
  let acc :=
    if k == "Lean.Parser.Command.example" then
      acc.push s!"Anonymous example declaration forbidden in {file} (use named theorem for axiom audit)"
    else if k == "Lean.Parser.Term.sorry" || k == "Lean.Parser.Tactic.tacticSorry" || k == "Lean.Parser.Tactic.tacticAdmit" then
      acc.push s!"Forbidden sorry/admit syntax ({k}) in {file}"
    else if k == "Lean.Parser.Command.axiom" then
      acc.push s!"Forbidden axiom syntax in {file}"
    else if k == "Lean.Parser.Tactic.nativeDecide" then
      acc.push s!"Forbidden native_decide syntax in {file}"
    else
      acc
  stx.getArgs.foldl (fun a child => auditSyntaxTree file child a) acc

private def auditLeanSourceFile (env : Environment) (file : System.FilePath) : IO (Array String) := do
  let contents ← IO.FS.readFile file
  let inputCtx := Parser.mkInputContext contents file.toString
  let (_, parserState, messages) ← Parser.parseHeader inputCtx
  let mut pState := parserState
  let mut msgs := messages
  let mut violations : Array String := #[]
  let pmctx : Parser.ParserModuleContext := { env := env, options := {} }
  while true do
    let (cmdStx, nextState, nextMsgs) := Parser.parseCommand inputCtx pmctx pState msgs
    pState := nextState
    msgs := nextMsgs
    violations := auditSyntaxTree file cmdStx violations
    if Parser.isTerminalCommand cmdStx then
      break
  if msgs.hasErrors then
    violations := violations.push s!"Lean syntax error while auditing {file}"
  return violations

private def runAxiomAudit : Lean.Elab.Command.CommandElabM Unit := do
  let env ← getEnv
  let root : System.FilePath := "."
  let leanFiles ← collectLeanFiles root
  let expectedModules := leanFiles.map (filePathToModuleName root)

  if expectedModules.isEmpty then
    throwError "AxiomAudit ERROR: No .lean module files found to audit."

  -- Verify EVERY .lean module file under formal/lean is imported in the audited environment
  let loadedModules := env.header.moduleNames
  for modName in expectedModules do
    if !loadedModules.contains modName then
      throwError "AxiomAudit ERROR: Module '{modName}' on disk is NOT imported by ModelIntelTables (unaudited file)."

  let mut theoremCount : Nat := 0
  let mut userTheoremCount : Nat := 0
  let mut defCount : Nat := 0
  let mut violations : Array String := #[]

  -- AST-level source audit catches anonymous `example` declarations that do not enter moduleData.constNames
  for file in leanFiles do
    let fileViolations ← auditLeanSourceFile env file
    violations := violations ++ fileViolations

  for modName in expectedModules do
    let some modIdx := env.getModuleIdx? modName
      | throwError "AxiomAudit ERROR: Missing module index for '{modName}'."
    let modData := env.header.moduleData[modIdx.toNat]!
    for cname in modData.constNames do
      if isCompilerIrHelper cname then
        continue
      let some cinfo := env.find? cname | continue
      match cinfo with
      | .axiomInfo _ =>
        violations := violations.push s!"User axiom declaration forbidden: {cname}"
      | .thmInfo _ =>
        theoremCount := theoremCount + 1
        if modName == `ModelIntelTables.Theorems then
          userTheoremCount := userTheoremCount + 1
        let (_, st) := (CollectAxioms.collect cname).run env {}
        for ax in st.axioms do
          if !allowedAxioms.contains ax then
            violations := violations.push s!"Theorem {cname} depends on disallowed axiom: {ax}"
      | .defnInfo _ =>
        defCount := defCount + 1
        let (_, st) := (CollectAxioms.collect cname).run env {}
        for ax in st.axioms do
          if !allowedAxioms.contains ax then
            violations := violations.push s!"Definition {cname} depends on disallowed axiom: {ax}"
      | .opaqueInfo _ =>
        violations := violations.push s!"Opaque declaration forbidden in audited tables: {cname}"
      | _ =>
        pure ()

  if userTheoremCount < 20 then
    throwError "AxiomAudit ERROR: Expected at least 20 theorems in ModelIntelTables.Theorems, found {userTheoremCount}."

  if !violations.isEmpty then
    let report := String.intercalate "\n" violations.toList
    throwError "AxiomAudit FAILED with {violations.size} violation(s):\n{report}"

  IO.println s!"AxiomAudit PASSED: {expectedModules.size} modules, {userTheoremCount} user theorems ({theoremCount} total), {defCount} definitions audited — 0 non-standard axioms."

#eval runAxiomAudit
