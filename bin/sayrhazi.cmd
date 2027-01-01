@echo off
rem Lanceur CMD du depot Sayrhazi (machine de developpement du noyau).
rem Placez <depot>\bin en tete du PATH pour que CMD utilise le depot.
node "%~dp0..\dist\cli\main.js" %*
