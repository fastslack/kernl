#!/bin/sh
# /usr/bin/kernl — the command's name before Kernl became LifeKernl. Scripts,
# aliases and the updater of releases up to 0.6.1 (which relaunches exactly this
# path) keep working through it. The notice goes to a person at a terminal
# only, never into a pipe or a log.
if [ -t 2 ]; then
  echo "kernl: this command is now 'lifekernl'. The old name still works and will be retired in a later release." >&2
fi
exec /usr/bin/lifekernl "$@"
