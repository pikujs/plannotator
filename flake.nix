{
  description = "Plannotator (pikujs fork: LAN Inbox transport and configurable listen address)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      inherit (pkgs) lib;
      version = "0.29.58-lan";

      # bun.lock is resolved in a fixed-output derivation (the sandbox has no network).
      # First build with `nix build .#plannotator` prints the real hash; put it below.
      bunDeps = pkgs.stdenv.mkDerivation {
        pname = "plannotator-bun-deps";
        inherit version;
        src = self;
        nativeBuildInputs = [ pkgs.bun pkgs.nodejs pkgs.cacert ];
        dontConfigure = true;
        dontFixup = true;
        outputHashMode = "recursive";
        outputHashAlgo = "sha256";
        outputHash = "sha256-UoOFF8sscKHvhO1oHGqiZMqgXm+1dU+FUNDPFnbeY3U=";
        buildPhase = ''
          runHook preBuild
          export HOME="$TMPDIR"
          export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"
          bun install --frozen-lockfile --ignore-scripts --no-progress
          runHook postBuild
        '';
        installPhase = ''
          runHook preInstall
          mkdir -p "$out"
          cp -a . "$out/"
          # flake.nix/lock name this hash; keeping them out makes the fixed-output hash stable across hash updates.
          rm -f "$out/flake.nix" "$out/flake.lock"
          runHook postInstall
        '';
      };
    in
    {
      packages.${system} = {
        plannotator = pkgs.stdenv.mkDerivation {
          pname = "plannotator";
          inherit version;
          src = self;
          nativeBuildInputs = [ pkgs.bun pkgs.nodejs pkgs.cacert pkgs.coreutils ];
          dontConfigure = true;
          # Do NOT patchelf or strip a compiled Bun binary: the JS payload is appended to the ELF and
          # located by an offset at the end of the file (same reason as the opencode V2 package).
          dontFixup = true;
          buildPhase = ''
            runHook preBuild
            export HOME="$TMPDIR"
            export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"
            cp -a ${bunDeps}/. .
            chmod -R u+w .
            patchShebangs --build .
            bun scripts/require-bun.ts
            bun run postinstall
            bun run build:review
            bun run build:hook
            bun build apps/hook/server/index.ts --compile \
              --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
              --no-compile-autoload-tsconfig --no-compile-autoload-package-json \
              --bytecode --format=esm --minify-syntax --minify-whitespace \
              --target=bun-linux-x64 \
              --define "__CLI_VERSION__=\"${version}\"" \
              --define __PLANNOTATOR_RELEASE__=true \
              --outfile plannotator
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            install -Dm755 plannotator "$out/bin/plannotator"
            runHook postInstall
          '';
          meta = {
            description = "Plannotator CLI (LAN Inbox transport fork)";
            mainProgram = "plannotator";
            license = lib.licenses.mit;
            platforms = [ system ];
          };
        };
        default = self.packages.${system}.plannotator;
      };

      overlays.default = final: prev: {
        plannotator = self.packages.${system}.plannotator;
      };

      devShells.${system}.default = pkgs.mkShell {
        packages = [ pkgs.bun pkgs.nodejs ];
      };
    };
}
