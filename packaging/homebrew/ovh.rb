class Ovh < Formula
  desc "Headless voice harness for local tools and coding agents"
  homepage "https://github.com/oborchers/open-voice-harness"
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
      exec bin/"ovh", "--home", testpath/"config", "--port", "17878", "--no-open"
    end
    begin
      health = shell_output("curl --fail --silent --retry 5 --retry-connrefused http://127.0.0.1:17878/healthz")
      assert_equal "ok #{version}", health.strip
      assert_match "<!doctype html>", shell_output("curl --fail --silent http://127.0.0.1:17878/")
    ensure
      Process.kill("TERM", pid)
      Process.wait(pid)
    end
  end
end
