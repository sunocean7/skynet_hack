@echo off
cd /d "%~dp0"
if exist ".runtime\python\python.exe" (
  ".runtime\python\python.exe" -c "import runpy,sys; sys.path.insert(0,'.'); runpy.run_path('launch.py',run_name='__main__')" --open %*
) else (
  python launch.py --open %*
)
if errorlevel 1 pause
