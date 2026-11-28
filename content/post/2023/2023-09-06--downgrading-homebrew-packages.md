---
slug: "post/2023/09/06/downgrading-homebrew-packages"
title: "How to downgrade a homebrew package"
date: 2023-09-06 21:28:32
update: 2026-11-28 22:06:55
---

Say you want to downgrade from Java 27 to Java 25 of the [Corretto](https://docs.aws.amazon.com/corretto/) distribution. First, check if Homebrew has a versioned package for this version.

```sh ${1} txt{2..8}
brew search corretto
==> Casks
corretto ✔
corretto@11
corretto@17
corretto@21
corretto@25
corretto@8
```

Good news, the list shows a `corretto@25` cask which you can install with this command.

```sh ${1}
brew install --cask corretto@25
```

Sometimes you may want to downgrade something that has *no versioned package* on Homebrew. For example, DuckDB doesn't have a versioned package for 1.5.6. In this case, create a local tap and put the formula file for the specific version in it.

:::note{title="What's a tap?", is=details}
A tap is a repository of package definitions (called casks and formulae) written in Ruby that Homebrew can install from.
:::

```sh ${1}
brew tap-new gwen/local
```

Next, download the Ruby file for the version you want from GitHub into the `Formula` directory of your tap.

```sh ${1}
curl --silent https://raw.githubusercontent.com/Homebrew/homebrew-core/af52bf850f0787d149f6a7de362ce0693b66084f/Formula/d/duckdb.rb | save $'(brew --repository gwen/local)/Formula/duckdb.rb'
```

Then install it as usual. Remember to put the tap name before the package name, else Homebrew will install it from the official repository.

```sh ${1}
brew install gwen/local/duckdb
```

This method also works for casks. First, create a `Casks` directory in your tap.

```sh ${1}
mkdir $'(brew --repository gwen/local)/Casks'
```

Then follow the same steps: download the Ruby file into `Casks`, and run `brew install --cask gwen/local/<caskname>`.

To move to a newer version later, replace the Ruby file in your tap with a newer one.
