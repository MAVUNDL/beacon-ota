require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "BeaconUpdater"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/beacon-ota/beacon-ota"
  s.license      = "MIT"
  s.authors      = { "Beacon" => "oss@beacon-ota.dev" }
  s.platforms    = { ios: "13.0" }
  s.source       = { git: "https://github.com/beacon-ota/beacon-ota.git", tag: "sdk-react-native@#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"

  s.dependency "React-Core"

  # ---------------------------------------------------------------------------------------------
  # NOTE — native Brotli dependency (NOT added here, see ios/BeaconUpdater.swift's `BrotliDecoding`
  # seam): decompressing a Beacon Delta Format v1 patch requires a Brotli decoder, and iOS's own
  # `Compression` framework does not support Brotli (only LZFSE/LZ4/LZMA/zlib). `pod install` could
  # not be run in this sandbox, so this dependency is documented rather than pinned — uncomment
  # and adjust once you've picked a concrete pod (a few real options, evaluate before committing):
  #
  #   s.dependency "brotli", "~> 1.1"          # thin wrapper around google/brotli's C library
  #
  # Then in BeaconUpdater.swift, replace `BrotliNotLinkedDecoder` with a real implementation that
  # calls `BrotliDecoderDecompress` from `<brotli/decode.h>` — a single-shot API, since patches are
  # already read fully into memory before decompression.
  # ---------------------------------------------------------------------------------------------

  if respond_to?(:install_modules_dependencies, true)
    install_modules_dependencies(s)
  end
end
