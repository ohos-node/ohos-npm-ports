# jq-node-bindings on OpenHarmony

This port builds the bundled jq, oniguruma, and N-API sources with the
OpenHarmony arm64 toolchain and publishes the stripped addon under
`prebuilds/openharmony-arm64/jq-node-bindings.node`. On OpenHarmony the loader
and install script select that prebuilt addon without running node-gyp.

Linux and macOS retain the upstream node-gyp source build. Upstream's npm
tarball does not publish the Windows `deps/jq/build/Release/libjq.lib` expected
by `binding.gyp`, so Windows installation completes without a native binding
and functional tests are limited to Linux, macOS, and OpenHarmony.
