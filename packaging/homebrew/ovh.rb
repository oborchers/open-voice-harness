# Render with render-formula.py using the archives from one release.
class Ovh < Formula
  desc "Headless voice harness for local tools and coding agents"
  homepage "https://github.com/oborchers/open-voice-harness"
  version "@VERSION@"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "@ASSET_ROOT@/ovh-darwin-arm64.tar.gz"
      sha256 "@DARWIN_ARM64@"
    else
      url "@ASSET_ROOT@/ovh-darwin-x64.tar.gz"
      sha256 "@DARWIN_X64@"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "@ASSET_ROOT@/ovh-linux-arm64.tar.gz"
      sha256 "@LINUX_ARM64@"
    else
      url "@ASSET_ROOT@/ovh-linux-x64.tar.gz"
      sha256 "@LINUX_X64@"
    end
  end

  def install
    libexec.install "ovh", "web"
    bin.install_symlink libexec/"ovh"
  end

  test do
    pid = fork do
      exec bin/"ovh", "--home", testpath/"config", "--port", "17878"
    end
    begin
      sleep 2
      assert_match '"session"', shell_output("curl --fail http://127.0.0.1:17878/v1/session")
      assert_match "<!doctype html>", shell_output("curl --fail http://127.0.0.1:17878/")
    ensure
      Process.kill("TERM", pid)
      Process.wait(pid)
    end
  end
end
