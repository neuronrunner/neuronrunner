; Neuron Runner Desktop — NSIS Installer Hook
; Automatically checks for Docker Desktop during installation and installs it
; if missing so Local Docker Containers work out of the box.

!macro customInstall
  DetailPrint "Checking for Docker Desktop..."

  ; Check if Docker Desktop or docker.exe is already installed
  IfFileExists "$PROGRAMFILES64\Docker\Docker\Docker Desktop.exe" docker_already_installed 0
  IfFileExists "$PROGRAMFILES\Docker\Docker\Docker Desktop.exe" docker_already_installed 0

  nsExec::ExecToStack 'cmd.exe /C where docker.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" docker_already_installed 0

  DetailPrint "Docker not found. Installing Docker Desktop (required for Local Containers)..."

  ; 1. Prefer winget (built into Windows 10/11)
  nsExec::ExecToStack 'cmd.exe /C where winget.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 download_docker_installer

  DetailPrint "Installing Docker Desktop via winget..."
  nsExec::ExecToLog 'winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements --silent'
  Pop $0
  StrCmp $0 "0" docker_install_done 0

download_docker_installer:
  DetailPrint "Downloading official Docker Desktop Installer..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri ''https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe'' -OutFile ''$TEMP\DockerDesktopInstaller.exe''"'
  Pop $0
  StrCmp $0 "0" 0 docker_install_skipped

  IfFileExists "$TEMP\DockerDesktopInstaller.exe" 0 docker_install_skipped
  DetailPrint "Running Docker Desktop Installer (quiet mode)..."
  nsExec::ExecToLog '"$TEMP\DockerDesktopInstaller.exe" install --quiet --accept-license'
  Pop $0
  Delete "$TEMP\DockerDesktopInstaller.exe"
  Goto docker_install_done

docker_already_installed:
  DetailPrint "Docker is already installed."
  Goto docker_install_done

docker_install_skipped:
  DetailPrint "Automatic Docker installation could not complete. You can finish setup inside Neuron Runner Desktop."

docker_install_done:
!macroend
